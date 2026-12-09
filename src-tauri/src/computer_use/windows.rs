//! Windows Graphics Capture and UI Automation share one Windows capture item.
use super::WindowTarget;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::sync::{
    Arc, LazyLock, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc::{SyncSender, sync_channel},
};
use std::time::{Duration, Instant};
use uuid::Uuid;
use windows::{
    Foundation::{Metadata::ApiInformation, TypedEventHandler},
    Graphics::{
        Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession},
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        Imaging::{
            BitmapAlphaMode, BitmapBounds, BitmapEncoder, BitmapPixelFormat, SoftwareBitmap,
        },
        SizeInt32,
    },
    Storage::Streams::{DataReader, InMemoryRandomAccessStream},
    Win32::{
        Foundation::{HWND, LPARAM},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::{D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_SDK_VERSION, D3D11CreateDevice},
            Dxgi::IDXGIDevice,
        },
        System::{
            Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
            WinRT::{
                Direct3D11::CreateDirect3D11DeviceFromDXGIDevice,
                Graphics::Capture::IGraphicsCaptureItemInterop, RO_INIT_MULTITHREADED,
                RoInitialize, RoUninitialize,
            },
        },
        UI::{
            Accessibility::{
                CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationInvokePattern,
                TreeScope_Descendants, UIA_ButtonControlTypeId, UIA_ControlTypePropertyId,
                UIA_InvokePatternId, UIA_NamePropertyId,
            },
            WindowsAndMessaging::{
                EnumWindows, GW_OWNER, GetClassNameW, GetDesktopWindow, GetShellWindow, GetWindow,
                GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
                SetForegroundWindow,
            },
        },
    },
    core::{BOOL, BSTR, Error, HSTRING, Interface, Result as WinResult, factory},
};

const MAX_TARGETS: usize = 24;
const MAX_PIXELS: i64 = 12_000_000;
const MAX_JPEG: u64 = 45_000; // Base64 must fit in the supervisor's 60 KB frame cap.
const NATIVE_ERROR: &str = "Windows could not access the selected window.";

#[derive(Default)]
struct Windows {
    choices: Vec<(Uuid, Arc<Window>)>,
    expires: Option<Instant>,
    expiry_task: Option<tokio::task::AbortHandle>,
    share: Option<(Uuid, Arc<Window>, bool)>,
}
static WINDOWS: LazyLock<Mutex<Windows>> = LazyLock::new(Mutex::default);
// Timeouts do not cancel a native RPC. Keep one uncancellable worker at most.
static NATIVE_JOB: LazyLock<Arc<tokio::sync::Semaphore>> =
    LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(1)));
type Job = Box<dyn FnOnce() + Send>;
// Capture items and their Closed subscriptions outlive individual requests.
// Keep the MTA alive between requests, including while the picker is idle.
static WORKER: LazyLock<std::io::Result<SyncSender<Job>>> = LazyLock::new(|| {
    let (sender, receiver) = sync_channel::<Job>(1);
    std::thread::Builder::new()
        .name("lascoria-windows-capture".to_owned())
        .spawn(move || {
            let Ok(_apartment) = Apartment::enter() else {
                return;
            };
            for job in receiver {
                job();
            }
        })?;
    Ok(sender)
});

struct Apartment;
impl Apartment {
    fn enter() -> WinResult<Self> {
        // SAFETY: Each successful initialization on this worker is balanced by Drop.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: This guard is created and dropped on the same blocking worker.
        unsafe { RoUninitialize() };
    }
}

async fn run<T: Send + 'static>(
    work: impl FnOnce() -> WinResult<T> + Send + 'static,
) -> Result<T, String> {
    let permit = NATIVE_JOB
        .clone()
        .try_acquire_owned()
        .map_err(|_| "Windows is still finishing the previous window request.")?;
    let (reply, result) = tokio::sync::oneshot::channel();
    WORKER
        .as_ref()
        .map_err(|_| NATIVE_ERROR)?
        .try_send(Box::new(move || {
            let outcome = work();
            drop(permit);
            let _ = reply.send(outcome);
        }))
        .map_err(|_| NATIVE_ERROR)?;
    tokio::time::timeout(Duration::from_secs(5), result)
        .await
        .map_err(|_| "The selected window did not respond in time.".to_owned())?
        .map_err(|_| NATIVE_ERROR.to_owned())?
        .map_err(|_| NATIVE_ERROR.to_owned())
}

struct Window {
    // An HWND is an opaque Win32 value. Storing the integer gives the wrapper
    // no ownership of the HWND; every use also checks the capture item's lifetime.
    handle: usize,
    process: u32,
    thread: u32,
    title: String,
    item: GraphicsCaptureItem,
    closed: Arc<AtomicBool>,
    closed_token: i64,
    revoked: AtomicBool,
}

impl Window {
    fn new(hwnd: HWND, process: u32, thread: u32, title: String) -> WinResult<Self> {
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        // SAFETY: The handle came from EnumWindows; the API verifies capturability.
        let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd)? };
        let closed = Arc::new(AtomicBool::new(false));
        let signal = closed.clone();
        let closed_token = item.Closed(&TypedEventHandler::new(move |_, _| {
            signal.store(true, Ordering::Release);
            Ok(())
        }))?;
        Ok(Self {
            handle: hwnd.0 as usize,
            process,
            thread,
            title,
            item,
            closed,
            closed_token,
            revoked: AtomicBool::new(false),
        })
    }

    fn hwnd(&self) -> HWND {
        HWND(self.handle as *mut _)
    }

    fn active(&self) -> bool {
        if self.closed.load(Ordering::Acquire) || self.revoked.load(Ordering::Acquire) {
            return false;
        }
        let mut process = 0;
        // SAFETY: These Win32 queries only use the HWND value and the local output buffer.
        unsafe {
            GetWindowThreadProcessId(self.hwnd(), Some(&mut process)) == self.thread
                && process == self.process
                && IsWindowVisible(self.hwnd()).as_bool()
                && !IsIconic(self.hwnd()).as_bool()
        }
    }

    fn has_selected_title(&self) -> bool {
        let mut title = [0; 256];
        // SAFETY: The local UTF-16 buffer is valid for this query.
        let length = unsafe { GetWindowTextW(self.hwnd(), &mut title) };
        length > 0 && String::from_utf16_lossy(&title[..length as usize]) == self.title
    }

    fn automation(&self) -> WinResult<(IUIAutomation2, IUIAutomationElement)> {
        // SAFETY: The worker initialized COM. UI Automation resolves only this HWND.
        unsafe {
            let client: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            client.SetConnectionTimeout(900)?;
            client.SetTransactionTimeout(900)?;
            let root = client.ElementFromHandle(self.hwnd())?;
            if root.CurrentNativeWindowHandle()? != self.hwnd()
                || u32::try_from(root.CurrentProcessId()?).ok() != Some(self.process)
            {
                return Err(Error::from_thread());
            }
            Ok((client, root))
        }
    }

    fn press(&self, label: &str) -> WinResult<bool> {
        let (client, root) = self.automation()?;
        // SAFETY: This worker initialized COM; the search starts at the leased root.
        unsafe {
            let name =
                client.CreatePropertyCondition(UIA_NamePropertyId, &BSTR::from(label).into())?;
            let button = client.CreatePropertyCondition(
                UIA_ControlTypePropertyId,
                &UIA_ButtonControlTypeId.0.into(),
            )?;
            let matches = root.FindAll(
                TreeScope_Descendants,
                &client.CreateAndCondition(&name, &button)?,
            )?;
            if matches.Length()? != 1 {
                return Ok(false);
            }
            let element = matches.GetElement(0)?;
            if u32::try_from(element.CurrentProcessId()?).ok() != Some(self.process)
                || !element.CurrentIsEnabled()?.as_bool()
                || element.CurrentIsOffscreen()?.as_bool()
                || element.CurrentName()? != label
            {
                return Ok(false);
            }
            let invoke: IUIAutomationInvokePattern =
                element.GetCurrentPatternAs(UIA_InvokePatternId)?;
            let current = client.ElementFromHandle(self.hwnd())?;
            if !client.CompareElements(&root, &current)?.as_bool() || !self.active() {
                return Ok(false);
            }
            invoke.Invoke()?;
        }
        Ok(true)
    }

    fn screenshot(&self) -> WinResult<Option<String>> {
        let mut size = self.item.Size()?;
        if !valid_size(size) {
            return Ok(None);
        }
        let device = graphics_device()?;
        let format = DirectXPixelFormat::B8G8R8A8UIntNormalized;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, format, 1, size)?;
        let result = (|| {
            let session = pool.CreateCaptureSession(&self.item)?;
            let frame = (|| {
                session.SetIsCursorCaptureEnabled(false)?;
                session.StartCapture()?;
                let deadline = Instant::now() + Duration::from_millis(1200);
                while Instant::now() < deadline && self.active() {
                    if let Ok(frame) = pool.TryGetNextFrame() {
                        let content = frame.ContentSize()?;
                        if !valid_size(content) {
                            return Ok(None);
                        }
                        if content.Width > size.Width || content.Height > size.Height {
                            // The pool has clipped a window that grew. Discard the old
                            // frame before reallocating, within the original deadline.
                            frame.Close()?;
                            pool.Recreate(&device, format, 1, content)?;
                            size = content;
                            continue;
                        }
                        let bitmap = SoftwareBitmap::CreateCopyFromSurfaceAsync(&frame.Surface()?)?
                            .join()?;
                        return encode(&bitmap, content);
                    }
                    std::thread::sleep(Duration::from_millis(16));
                }
                Ok(None)
            })();
            let _ = session.Close();
            frame
        })();
        let _ = pool.Close();
        result
    }
}

fn valid_size(size: SizeInt32) -> bool {
    size.Width >= 2
        && size.Height >= 2
        && i64::from(size.Width) * i64::from(size.Height) <= MAX_PIXELS
}

impl Drop for Window {
    fn drop(&mut self) {
        let _ = self.item.RemoveClosed(self.closed_token);
    }
}

fn graphics_device() -> WinResult<IDirect3DDevice> {
    let mut device = None;
    // SAFETY: The only output pointer points to a live Option. No adapter is borrowed.
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )
        .or_else(|_| {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_WARP,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )
        })?;
        let device: IDXGIDevice = device.ok_or_else(Error::from_thread)?.cast()?;
        CreateDirect3D11DeviceFromDXGIDevice(&device)?.cast()
    }
}

fn encode(bitmap: &SoftwareBitmap, content: SizeInt32) -> WinResult<Option<String>> {
    let width = bitmap.PixelWidth()?;
    let height = bitmap.PixelHeight()?;
    if content.Width > width || content.Height > height {
        return Ok(None);
    }
    let bitmap = SoftwareBitmap::ConvertWithAlpha(
        bitmap,
        BitmapPixelFormat::Bgra8,
        BitmapAlphaMode::Ignore,
    )?;
    let width = width as u32;
    let height = height as u32;
    let longest = width.max(height);
    for limit in [960, 720, 480, 320] {
        let stream = InMemoryRandomAccessStream::new()?;
        let encoder =
            BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId()?, &stream)?.join()?;
        encoder.SetSoftwareBitmap(&bitmap)?;
        if longest > limit || content.Width as u32 != width || content.Height as u32 != height {
            let scale = longest.min(limit);
            // WinRT crops after scaling. Keep the output within the reported
            // content rectangle instead of encoding the entire surface.
            let scaled =
                |size| (u64::from(size) * u64::from(scale) / u64::from(longest)).max(1) as u32;
            let transform = encoder.BitmapTransform()?;
            if scale < longest {
                transform.SetScaledWidth(scaled(width))?;
                transform.SetScaledHeight(scaled(height))?;
            }
            transform.SetBounds(BitmapBounds {
                X: 0,
                Y: 0,
                Width: scaled(content.Width as u32),
                Height: scaled(content.Height as u32),
            })?;
        }
        encoder.FlushAsync()?.join()?;
        let size = stream.Size()?;
        if size > 0 && size <= MAX_JPEG {
            let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
            if reader.LoadAsync(size as u32)?.join()? == size as u32 {
                let mut bytes = vec![0; size as usize];
                reader.ReadBytes(&mut bytes)?;
                return Ok(Some(STANDARD.encode(bytes)));
            }
        }
    }
    Ok(None)
}

pub(super) fn supported() -> bool {
    let Ok(_apartment) = Apartment::enter() else {
        // The main UI thread may already be initialized in the STA.
        return capture_supported();
    };
    capture_supported()
}

fn capture_supported() -> bool {
    GraphicsCaptureSession::IsSupported().unwrap_or(false)
        && ApiInformation::IsPropertyPresent(
            &HSTRING::from("Windows.Graphics.Capture.GraphicsCaptureSession"),
            &HSTRING::from("IsCursorCaptureEnabled"),
        )
        .unwrap_or(false)
}

pub(super) fn accessibility_allowed() -> bool {
    true // UI Automation handles per-target access at share time.
}

pub(super) async fn targets() -> Result<Vec<WindowTarget>, String> {
    let set = run(|| {
        unsafe extern "system" fn collect(hwnd: HWND, context: LPARAM) -> BOOL {
            // SAFETY: EnumWindows calls synchronously while the local Vec is alive.
            let windows = unsafe { &mut *(context.0 as *mut Vec<Arc<Window>>) };
            if windows.len() >= MAX_TARGETS {
                return BOOL(1);
            }
            let mut title = [0; 256];
            let mut class = [0; 64];
            let mut process = 0;
            // SAFETY: The handle is supplied by Windows and the output buffers are local.
            let (thread, length) = unsafe {
                if !IsWindowVisible(hwnd).as_bool()
                    || IsIconic(hwnd).as_bool()
                    || GetWindow(hwnd, GW_OWNER).is_ok()
                    || hwnd == GetDesktopWindow()
                    || hwnd == GetShellWindow()
                {
                    return BOOL(1);
                }
                let size = GetClassNameW(hwnd, &mut class);
                if size <= 0
                    || matches!(
                        String::from_utf16_lossy(&class[..size as usize]).as_str(),
                        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
                    )
                {
                    return BOOL(1);
                }
                (
                    GetWindowThreadProcessId(hwnd, Some(&mut process)),
                    GetWindowTextW(hwnd, &mut title),
                )
            };
            if process != std::process::id() && process != 0 && thread != 0 && length > 0 {
                let title = String::from_utf16_lossy(&title[..length as usize]);
                if !title.trim().is_empty()
                    && let Ok(window) = Window::new(hwnd, process, thread, title)
                {
                    windows.push(Arc::new(window));
                }
            }
            BOOL(1)
        }
        let mut windows: Vec<Arc<Window>> = Vec::new();
        // SAFETY: The callback borrows a local Vec and completes before EnumWindows returns.
        unsafe {
            EnumWindows(
                Some(collect),
                LPARAM(std::ptr::from_mut(&mut windows) as isize),
            )?
        };
        Ok(windows)
    })
    .await?;
    let mut state = WINDOWS.lock().map_err(|_| NATIVE_ERROR)?;
    state.expires = Some(Instant::now() + Duration::from_secs(45));
    state.choices = set
        .iter()
        .filter(|window| {
            set.iter()
                .filter(|other| other.title == window.title)
                .count()
                == 1
        })
        .cloned()
        .map(|window| (Uuid::new_v4(), window))
        .collect();
    if let Some(task) = state.expiry_task.take() {
        task.abort();
    }
    state.expiry_task = state.choices.first().map(|(id, _)| expire_targets(*id));
    Ok(state
        .choices
        .iter()
        .map(|(id, window)| WindowTarget {
            id: *id,
            title: window.title.clone(),
        })
        .collect())
}

// Target IDs are unique per enumeration. A late cancellation cannot clear
// the choices from a newer picker or affect an active share.
pub(super) fn discard_targets(id: Uuid) {
    let choices = {
        let Ok(mut state) = WINDOWS.lock() else {
            return;
        };
        if !state.choices.iter().any(|(target, _)| *target == id) {
            return;
        }
        state.expires = None;
        if let Some(task) = state.expiry_task.take() {
            task.abort();
        }
        std::mem::take(&mut state.choices)
    };
    drop(choices);
}

fn expire_targets(id: Uuid) -> tokio::task::AbortHandle {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(45)).await;
        discard_targets(id);
    })
    .abort_handle()
}

pub(super) async fn pick(
    lease: Uuid,
    interacts: bool,
    target: Option<Uuid>,
) -> Result<Option<String>, String> {
    let window = {
        let mut state = WINDOWS.lock().map_err(|_| NATIVE_ERROR)?;
        if let Some(task) = state.expiry_task.take() {
            task.abort();
        }
        if state
            .expires
            .take()
            .is_none_or(|until| until <= Instant::now())
        {
            state.choices.clear();
            return Err("Refresh the window list and choose a window again.".into());
        }
        let (_, window) = std::mem::take(&mut state.choices)
            .into_iter()
            .find(|(id, window)| {
                Some(*id) == target && window.active() && window.has_selected_title()
            })
            .ok_or("The selected window has closed or changed.")?;
        if state.share.is_some() {
            return Err("Stop sharing the current window first.".into());
        }
        state.share = Some((lease, window.clone(), interacts));
        window
    };
    if interacts {
        let selected = window.clone();
        run(move || {
            selected.automation()?;
            Ok(())
        })
        .await?;
    }
    Ok(Some(window.title.clone()))
}

fn shared(lease: Uuid) -> Option<(Arc<Window>, bool)> {
    WINDOWS
        .lock()
        .ok()?
        .share
        .as_ref()
        .filter(|(id, window, _)| *id == lease && window.active())
        .map(|(_, window, interacts)| (window.clone(), *interacts))
}

pub(super) async fn frame(lease: Uuid) -> Result<Option<String>, String> {
    let Some((window, _)) = shared(lease) else {
        return Ok(None);
    };
    run(move || {
        let frame = window.screenshot()?;
        Ok(frame.filter(|_| window.active()))
    })
    .await
}

pub(super) async fn scope(lease: Uuid) -> Result<Option<String>, String> {
    Ok(shared(lease)
        .map(|(_, interacts)| if interacts { "interact" } else { "observe" }.to_owned()))
}

pub(super) async fn control(lease: Uuid, label: Option<&str>) -> Result<bool, String> {
    let Some((window, true)) = shared(lease) else {
        return Ok(false);
    };
    let label = label.map(str::to_owned);
    run(move || {
        if !window.active() {
            return Ok(false);
        }
        match label {
            Some(label) => window.press(&label),
            // SAFETY: Only the user-triggered focus button reaches this branch.
            None => Ok(unsafe { SetForegroundWindow(window.hwnd()).as_bool() }),
        }
    })
    .await
}

pub(super) fn stop(lease: Uuid) {
    if let Ok(mut state) = WINDOWS.lock()
        && state.share.as_ref().is_some_and(|(id, _, _)| *id == lease)
        && let Some((_, window, _)) = state.share.take()
    {
        window.revoked.store(true, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::{Graphics::Imaging::BitmapDecoder, Storage::Streams::DataWriter};

    #[test]
    fn jpeg_crops_the_window_to_the_reported_content_size() -> WinResult<()> {
        let _apartment = Apartment::enter()?;
        for (width, height, expected_width, expected_height) in
            [(450, 280, 436, 273), (1440, 900, 290, 182)]
        {
            let bitmap = SoftwareBitmap::Create(BitmapPixelFormat::Bgra8, width, height)?;
            let content = SizeInt32 {
                Width: 436,
                Height: 273,
            };
            let jpeg = encode(&bitmap, content)?.expect("valid window region produces a JPEG");
            let bytes = STANDARD.decode(jpeg).expect("encoder returns base64");
            let stream = InMemoryRandomAccessStream::new()?;
            let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
            writer.WriteBytes(&bytes)?;
            writer.StoreAsync()?.join()?;
            writer.DetachStream()?;
            let decoder = BitmapDecoder::CreateAsync(&stream)?.join()?;
            assert_eq!(decoder.PixelWidth()?, expected_width);
            assert_eq!(decoder.PixelHeight()?, expected_height);
        }
        Ok(())
    }
}
