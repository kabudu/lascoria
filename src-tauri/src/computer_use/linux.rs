//! Local X11 window sharing. XComposite supplies pixels and AT-SPI supplies named actions.
use super::WindowTarget;
use atspi::{
    AccessibilityConnection, CoordType, ObjectRefOwned, Role, State,
    proxy::{
        accessible::{AccessibleProxy, ObjectRefExt},
        action::ActionProxy,
        component::ComponentProxy,
    },
    zbus::{fdo::DBusProxy, proxy::CacheProperties},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    collections::HashSet,
    error::Error,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use uuid::Uuid;
use x11rb::{
    connection::Connection,
    protocol::{
        Event,
        composite::{self, Redirect},
        res::{self, ClientIdMask, ClientIdSpec},
        xproto::{
            Atom, AtomEnum, ChangeWindowAttributesAux, ClientMessageEvent, ConnectionExt,
            EventMask, GetGeometryReply, ImageFormat, ImageOrder, MapState, WindowClass,
        },
    },
    rust_connection::RustConnection,
};

type NativeResult<T> = Result<T, Box<dyn Error + Send + Sync>>;
type Rect = (i32, i32, i32, i32);
const MAX_WINDOWS: usize = 24;
const MAX_PIXELS: usize = 12_000_000;
const MAX_JPEG: usize = 45_000;
const MAX_ACCESSIBLE_NODES: usize = 192;
const NATIVE_ERROR: &str = "Linux could not access the selected window.";

#[derive(Default)]
struct StateSlot {
    choices: Vec<(Uuid, Arc<Window>)>,
    expires: Option<Instant>,
    expiry_task: Option<tokio::task::AbortHandle>,
    active: Option<Share>,
}

struct Share {
    id: Uuid,
    window: Arc<Window>,
    access: Option<Arc<AccessibleWindow>>,
}

static WINDOWS: LazyLock<Mutex<StateSlot>> = LazyLock::new(Mutex::default);
static X_JOB: LazyLock<Arc<tokio::sync::Semaphore>> =
    LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(1)));

async fn x_request<T: Send + 'static>(
    work: impl FnOnce() -> NativeResult<T> + Send + 'static,
) -> Result<T, String> {
    let permit = X_JOB
        .clone()
        .try_acquire_owned()
        .map_err(|_| "Linux is still finishing the previous window request.")?;
    let job = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    });
    tokio::time::timeout(Duration::from_secs(3), job)
        .await
        .map_err(|_| "The selected window did not respond in time.".to_owned())?
        .map_err(|_| NATIVE_ERROR.to_owned())?
        .map_err(|_| NATIVE_ERROR.to_owned())
}

struct Display {
    x: RustConnection,
    root: u32,
    client_list: Atom,
    window_name: Atom,
    utf8: Atom,
    active_window: Atom,
    frame_extents: Atom,
    window_type: Atom,
    desktop_type: Atom,
    dock_type: Atom,
    destroyed: Mutex<HashSet<u32>>,
}

impl Display {
    fn open() -> NativeResult<Self> {
        if !supported() {
            return Err("A local X11 desktop is required.".into());
        }
        let (x, screen) = x11rb::connect(None)?;
        let root = x.setup().roots[screen].root;
        let version = composite::query_version(&x, 0, 4)?.reply()?;
        if version.major_version == 0 && version.minor_version < 2 {
            return Err("XComposite window capture is unavailable.".into());
        }
        let atom = |name: &str| -> NativeResult<Atom> {
            Ok(x.intern_atom(false, name.as_bytes())?.reply()?.atom)
        };
        Ok(Self {
            root,
            client_list: atom("_NET_CLIENT_LIST")?,
            window_name: atom("_NET_WM_NAME")?,
            utf8: atom("UTF8_STRING")?,
            active_window: atom("_NET_ACTIVE_WINDOW")?,
            frame_extents: atom("_NET_FRAME_EXTENTS")?,
            window_type: atom("_NET_WM_WINDOW_TYPE")?,
            desktop_type: atom("_NET_WM_WINDOW_TYPE_DESKTOP")?,
            dock_type: atom("_NET_WM_WINDOW_TYPE_DOCK")?,
            x,
            destroyed: Mutex::new(HashSet::new()),
        })
    }

    fn title(&self, id: u32) -> NativeResult<String> {
        let value = self
            .x
            .get_property(false, id, self.window_name, self.utf8, 0, 200)?
            .reply()?;
        if value.format == 8 && value.bytes_after == 0 && !value.value.is_empty() {
            return Ok(String::from_utf8(value.value)?.trim().to_owned());
        }
        let value = self
            .x
            .get_property(false, id, AtomEnum::WM_NAME, AtomEnum::STRING, 0, 200)?
            .reply()?;
        if value.format != 8 || value.bytes_after != 0 {
            return Err("The window has no usable title.".into());
        }
        Ok(String::from_utf8_lossy(&value.value).trim().to_owned())
    }

    fn process(&self, id: u32) -> Option<u32> {
        let spec = ClientIdSpec {
            client: id,
            mask: ClientIdMask::LOCAL_CLIENT_PID,
        };
        res::query_client_ids(&self.x, &[spec])
            .ok()?
            .reply()
            .ok()?
            .ids
            .into_iter()
            .find(|owner| owner.spec.mask == ClientIdMask::LOCAL_CLIENT_PID)?
            .value
            .first()
            .copied()
            .filter(|&pid| pid > 0)
    }

    fn app_window(&self, id: u32) -> NativeResult<bool> {
        let types = self
            .x
            .get_property(false, id, self.window_type, AtomEnum::ATOM, 0, 16)?
            .reply()?;
        Ok(types.bytes_after == 0
            && !types
                .value32()
                .into_iter()
                .flatten()
                .any(|kind| kind == self.desktop_type || kind == self.dock_type))
    }

    fn alive(&self, id: u32) -> NativeResult<bool> {
        let attributes = self.x.get_window_attributes(id)?.reply()?;
        let mut destroyed = self.destroyed.lock().map_err(|_| NATIVE_ERROR)?;
        while let Some(event) = self.x.poll_for_event()? {
            if let Event::DestroyNotify(notice) = event {
                destroyed.insert(notice.window);
            }
        }
        Ok(!destroyed.contains(&id)
            && attributes.map_state == MapState::VIEWABLE
            && attributes.class == WindowClass::INPUT_OUTPUT)
    }
}

struct Window {
    display: Arc<Display>,
    id: u32,
    title: String,
    pid: Option<u32>,
    revoked: AtomicBool,
}

impl Window {
    fn active(&self) -> bool {
        !self.revoked.load(Ordering::Acquire) && self.display.alive(self.id).unwrap_or(false)
    }

    fn geometry(&self) -> NativeResult<[Rect; 2]> {
        let x = &self.display.x;
        let geometry = x.get_geometry(self.id)?.reply()?;
        let position = x
            .translate_coordinates(self.id, self.display.root, 0, 0)?
            .reply()?;
        let inner: Rect = (
            position.dst_x.into(),
            position.dst_y.into(),
            geometry.width.into(),
            geometry.height.into(),
        );
        let extents = x
            .get_property(
                false,
                self.id,
                self.display.frame_extents,
                AtomEnum::CARDINAL,
                0,
                4,
            )?
            .reply()?;
        let padding: Vec<_> = extents.value32().into_iter().flatten().collect();
        let outer = match padding.as_slice() {
            [left, right, top, bottom] if padding.iter().all(|pad| *pad <= 128) => (
                inner.0 - *left as i32,
                inner.1 - *top as i32,
                inner.2 + (left + right) as i32,
                inner.3 + (top + bottom) as i32,
            ),
            _ => inner,
        };
        Ok([inner, outer])
    }

    fn capture(&self) -> NativeResult<Option<String>> {
        let display = &self.display;
        let x = &display.x;
        if !self.active() {
            return Ok(None);
        }
        let id = x.generate_id()?;
        composite::name_window_pixmap(x, self.id, id)?.check()?;
        let result = (|| {
            let geometry = x.get_geometry(id)?.reply()?;
            let (width, height) = (usize::from(geometry.width), usize::from(geometry.height));
            if width < 2 || height < 2 || width * height > MAX_PIXELS {
                return Ok(None);
            }
            let visual = x.get_window_attributes(self.id)?.reply()?.visual;
            let format = pixel_format(x, geometry, visual)?;
            let data = x
                .get_image(
                    ImageFormat::Z_PIXMAP,
                    id,
                    0,
                    0,
                    geometry.width,
                    geometry.height,
                    u32::MAX,
                )?
                .reply()?
                .data;
            if !self.active() {
                return Ok(None);
            }
            jpeg(&data, width, height, format)
        })();
        let _ = x.free_pixmap(id).and_then(|_| x.flush());
        result
    }

    fn focus(&self) -> NativeResult<bool> {
        if !self.active() {
            return Ok(false);
        }
        let display = &self.display;
        let source_indication = 1; // Normal application handling a local user click.
        let event = ClientMessageEvent::new(
            32,
            self.id,
            display.active_window,
            [source_indication, x11rb::CURRENT_TIME, 0, 0, 0],
        );
        display
            .x
            .send_event(
                false,
                display.root,
                EventMask::SUBSTRUCTURE_NOTIFY | EventMask::SUBSTRUCTURE_REDIRECT,
                event,
            )?
            .check()?;
        for _ in 0..10 {
            let active = display
                .x
                .get_property(
                    false,
                    display.root,
                    display.active_window,
                    AtomEnum::WINDOW,
                    0,
                    1,
                )?
                .reply()?;
            if active.value32().and_then(|mut ids| ids.next()) == Some(self.id) {
                return Ok(self.active());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(false)
    }
}

#[derive(Clone, Copy)]
struct Pixels {
    bytes: usize,
    row: usize,
    order: ImageOrder,
    shift: [u32; 3],
}

fn pixel_format(
    x: &RustConnection,
    geometry: GetGeometryReply,
    visual: u32,
) -> NativeResult<Pixels> {
    let setup = x.setup();
    let format = setup
        .pixmap_formats
        .iter()
        .find(|format| format.depth == geometry.depth)
        .ok_or("Unsupported X11 pixel depth.")?;
    let visual = setup
        .roots
        .iter()
        .flat_map(|screen| &screen.allowed_depths)
        .flat_map(|depth| &depth.visuals)
        .find(|entry| entry.visual_id == visual)
        .ok_or("Unknown X11 window visual.")?;
    let masks = [visual.red_mask, visual.green_mask, visual.blue_mask];
    if !matches!(format.bits_per_pixel, 24 | 32)
        || !matches!(format.scanline_pad, 8 | 16 | 32)
        || masks
            .iter()
            .any(|mask| mask.count_ones() != 8 || (*mask >> mask.trailing_zeros()) != 255)
        || masks[0] & masks[1] != 0
        || (masks[0] | masks[1]) & masks[2] != 0
    {
        return Err("Unsupported X11 pixel format.".into());
    }
    let bytes = usize::from(format.bits_per_pixel / 8);
    let pad = usize::from(format.scanline_pad / 8);
    Ok(Pixels {
        bytes,
        row: (usize::from(geometry.width) * bytes).div_ceil(pad) * pad,
        order: setup.image_byte_order,
        shift: masks.map(u32::trailing_zeros),
    })
}

fn jpeg(data: &[u8], width: usize, height: usize, format: Pixels) -> NativeResult<Option<String>> {
    if data.len() < format.row * height {
        return Ok(None);
    }
    let longest = width.max(height);
    for limit in [960, 720, 480, 320] {
        let limit = limit.min(longest);
        let w = (width * limit / longest).max(1);
        let h = (height * limit / longest).max(1);
        let mut rgb = Vec::with_capacity(w * h * 3);
        for y in 0..h {
            let row = y * height / h * format.row;
            for x in 0..w {
                let offset = row + x * width / w * format.bytes;
                let mut bytes = [0; 4];
                if format.order == ImageOrder::LSB_FIRST {
                    bytes[..format.bytes].copy_from_slice(&data[offset..offset + format.bytes]);
                } else {
                    bytes[4 - format.bytes..].copy_from_slice(&data[offset..offset + format.bytes]);
                    bytes.reverse();
                }
                let value = u32::from_le_bytes(bytes);
                rgb.extend(format.shift.map(|shift| (value >> shift) as u8));
            }
        }
        let mut encoded = Vec::new();
        jpeg_encoder::Encoder::new(&mut encoded, 72).encode(
            &rgb,
            w as u16,
            h as u16,
            jpeg_encoder::ColorType::Rgb,
        )?;
        if encoded.len() <= MAX_JPEG {
            return Ok(Some(STANDARD.encode(encoded)));
        }
    }
    Ok(None)
}

struct AccessibleWindow {
    bus: AccessibilityConnection,
    frame: ObjectRefOwned,
}

impl AccessibleWindow {
    async fn bind(window: Arc<Window>) -> NativeResult<Self> {
        let pid = window
            .pid
            .ok_or("The X server did not identify the window's process.")?;
        let x_window = window.clone();
        let geometry =
            x_request(move || x_window.active().then(|| x_window.geometry()).transpose())
                .await?
                .ok_or("The selected window closed.")?;
        let bus = AccessibilityConnection::new().await?;
        let frame = accessible_frame(&bus, pid, &window.title, geometry)
            .await?
            .ok_or("Linux could not identify a unique accessible window.")?;
        Ok(Self { bus, frame })
    }

    async fn press(&self, window: Arc<Window>, label: &str) -> NativeResult<bool> {
        let Some(pid) = window.pid else {
            return Ok(false);
        };
        let x_window = window.clone();
        let Some(geometry) =
            x_request(move || x_window.active().then(|| x_window.geometry()).transpose()).await?
        else {
            return Ok(false);
        };
        if accessible_frame(&self.bus, pid, &window.title, geometry)
            .await?
            .as_ref()
            != Some(&self.frame)
        {
            return Ok(false);
        }
        let conn = self.bus.connection();
        let frame = self.frame.as_accessible_proxy(conn).await?;
        let mut nodes = frame.get_children().await?;
        let mut remaining = MAX_ACCESSIBLE_NODES;
        let mut target = None;
        while let Some(reference) = nodes.pop() {
            if remaining == 0 || reference.name() != self.frame.name() {
                return Ok(false);
            }
            remaining -= 1;
            let node = reference.as_accessible_proxy(conn).await?;
            if node.get_role().await? == Role::Button && node.name().await? == label {
                if target.is_some() {
                    return Ok(false);
                }
                let states = node.get_state().await?;
                if !states.contains(State::Enabled)
                    || !states.contains(State::Sensitive)
                    || !states.contains(State::Showing)
                {
                    return Ok(false);
                }
                target = Some(reference.clone());
            }
            let children = node.get_children().await?;
            if nodes.len() + children.len() > remaining {
                return Ok(false);
            }
            nodes.extend(children);
        }
        let Some(target) = target else {
            return Ok(false);
        };
        let action = ActionProxy::builder(conn)
            .destination(target.name().ok_or("No accessibility bus owner.")?.clone())?
            .path(target.path().clone())?
            .build()
            .await?;
        let actions = action.get_actions().await?;
        let mut presses = actions.iter().enumerate().filter(|(_, action)| {
            action.name.eq_ignore_ascii_case("click") || action.name.eq_ignore_ascii_case("press")
        });
        let Some((index, _)) = presses.next() else {
            return Ok(false);
        };
        if presses.next().is_some() || !x_request(move || Ok(window.active())).await? {
            return Ok(false);
        }
        Ok(action.do_action(i32::try_from(index)?).await?)
    }
}

async fn accessible_frame(
    access: &AccessibilityConnection,
    pid: u32,
    title: &str,
    geometry: [Rect; 2],
) -> NativeResult<Option<ObjectRefOwned>> {
    let conn = access.connection();
    let registry = AccessibleProxy::builder(conn)
        .destination("org.a11y.atspi.Registry")?
        .cache_properties(CacheProperties::No)
        .build()
        .await?;
    let dbus = DBusProxy::new(conn).await?;
    let apps = registry.get_children().await?;
    let mut exact = None;
    for app in apps.into_iter().take(96) {
        let Some(owner) = app.name() else {
            continue;
        };
        let owner_pid = dbus
            .get_connection_unix_process_id(owner.clone().into())
            .await
            .ok();
        if owner_pid != Some(pid) {
            continue;
        }
        let app = app.as_accessible_proxy(conn).await?;
        let frames = app.get_children().await?;
        if frames.len() > MAX_WINDOWS {
            return Ok(None);
        }
        for reference in frames {
            if reference.name() != Some(owner) {
                return Ok(None);
            }
            let frame = reference.as_accessible_proxy(conn).await?;
            let role = frame.get_role().await?;
            let title_matches = frame.name().await? == title;
            if !matches!(role, Role::Frame | Role::Dialog) || !title_matches {
                continue;
            }
            let component = ComponentProxy::builder(conn)
                .destination(owner.clone())?
                .path(reference.path().clone())?
                .build()
                .await?;
            let (fx, fy, fw, fh) = component.get_extents(CoordType::Screen).await?;
            if geometry.into_iter().any(|(x, y, width, height)| {
                fx.abs_diff(x) <= 8
                    && fy.abs_diff(y) <= 8
                    && fw.abs_diff(width) <= 16
                    && fh.abs_diff(height) <= 16
            }) {
                if exact.is_some() {
                    return Ok(None);
                }
                exact = Some(reference);
            }
        }
    }
    Ok(exact)
}

pub(super) fn supported() -> bool {
    if super::wayland::is_wayland() {
        return super::wayland::supported();
    }
    std::env::var("DISPLAY")
        .is_ok_and(|display| display.starts_with(':') || display.starts_with("unix:"))
}

pub(super) fn accessibility_allowed() -> bool {
    true // Availability is checked against the selected app's AT-SPI window.
}

pub(super) async fn targets() -> Result<Vec<WindowTarget>, String> {
    if super::wayland::is_wayland() {
        return Err("Use the system window picker.".into());
    }
    let windows = x_request(|| {
        let display = Arc::new(Display::open()?);
        let x = &display.x;
        let clients = x
            .get_property(
                false,
                display.root,
                display.client_list,
                AtomEnum::WINDOW,
                0,
                256,
            )?
            .reply()?;
        let ids = clients
            .value32()
            .ok_or("The window manager does not publish its window list.")?;
        let mut windows = Vec::new();
        for id in ids {
            if windows.len() >= MAX_WINDOWS {
                break;
            }
            let watch = x.change_window_attributes(
                id,
                &ChangeWindowAttributesAux::new().event_mask(EventMask::STRUCTURE_NOTIFY),
            );
            if watch.ok().is_none_or(|cookie| cookie.check().is_err())
                || !display.alive(id).unwrap_or(false)
            {
                continue;
            }
            let Ok(title) = display.title(id) else {
                continue;
            };
            let pid = display.process(id);
            if title.is_empty()
                || pid.is_none()
                || pid == Some(std::process::id())
                || !display.app_window(id).unwrap_or(false)
            {
                continue;
            }
            windows.push(Arc::new(Window {
                display: display.clone(),
                id,
                title,
                pid,
                revoked: AtomicBool::new(false),
            }));
        }
        Ok(windows)
    })
    .await?;
    let choices: Vec<_> = windows
        .iter()
        .filter(|window| {
            windows
                .iter()
                .filter(|other| other.title == window.title)
                .count()
                == 1
        })
        .map(|window| (Uuid::new_v4(), window.clone()))
        .collect();
    let result = choices
        .iter()
        .map(|(id, window)| WindowTarget {
            id: *id,
            title: window.title.clone(),
        })
        .collect();
    let mut state = WINDOWS.lock().map_err(|_| NATIVE_ERROR)?;
    state.expires = Some(Instant::now() + Duration::from_secs(45));
    state.choices = choices;
    if let Some(task) = state.expiry_task.take() {
        task.abort();
    }
    state.expiry_task = state.choices.first().map(|(id, _)| expire_targets(*id));
    Ok(result)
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
    if super::wayland::is_wayland() {
        if interacts || target.is_some() {
            return Err("Use the system window picker to observe a window.".into());
        }
        return super::wayland::pick(lease).await;
    }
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
            .find(|(id, _)| Some(*id) == target)
            .ok_or("The selected window has closed or changed.")?;
        if state.active.is_some() {
            return Err("Stop sharing the current window first.".into());
        }
        state.active = Some(Share {
            id: lease,
            window: window.clone(),
            access: None,
        });
        window
    };
    let x_window = window.clone();
    x_request(move || {
        if !x_window.active()
            || !x_window.display.app_window(x_window.id)?
            || x_window.display.title(x_window.id)? != x_window.title
        {
            return Err("The selected window has closed or changed.".into());
        }
        composite::redirect_window(&x_window.display.x, x_window.id, Redirect::AUTOMATIC)?
            .check()?;
        Ok(())
    })
    .await?;
    if interacts {
        let bound = tokio::time::timeout(
            Duration::from_secs(3),
            AccessibleWindow::bind(window.clone()),
        )
        .await;
        #[cfg(test)]
        if let Ok(Err(error)) = &bound {
            eprintln!("Fixture accessibility binding: {error}");
        }
        let access = bound
            .ok()
            .and_then(Result::ok)
            .ok_or("Linux could not identify this window for interaction. Try Observe instead.")?;
        let mut state = WINDOWS.lock().map_err(|_| NATIVE_ERROR)?;
        let share = state
            .active
            .as_mut()
            .filter(|share| share.id == lease)
            .ok_or("Window sharing ended.")?;
        share.access = Some(Arc::new(access));
    }
    Ok(Some(window.title.clone()))
}

fn shared(lease: Uuid) -> Option<(Arc<Window>, Option<Arc<AccessibleWindow>>)> {
    let guard = WINDOWS.lock().ok()?;
    let share = guard.active.as_ref().filter(|share| share.id == lease)?;
    Some((share.window.clone(), share.access.clone()))
}

pub(super) async fn frame(lease: Uuid) -> Result<Option<String>, String> {
    if super::wayland::is_wayland() {
        return super::wayland::frame(lease).await;
    }
    let Some((window, _)) = shared(lease) else {
        return Ok(None);
    };
    x_request(move || window.capture()).await
}

pub(super) async fn scope(lease: Uuid) -> Result<Option<String>, String> {
    if super::wayland::is_wayland() {
        return Ok(super::wayland::active(lease).then(|| "observe".to_owned()));
    }
    let Some((window, access)) = shared(lease) else {
        return Ok(None);
    };
    let active = x_request(move || Ok(window.active())).await?;
    Ok(active.then(|| {
        if access.is_some() {
            "interact"
        } else {
            "observe"
        }
        .to_owned()
    }))
}

pub(super) async fn control(lease: Uuid, label: Option<&str>) -> Result<bool, String> {
    let Some((window, Some(access))) = shared(lease) else {
        return Ok(false);
    };
    if let Some(label) = label {
        return tokio::time::timeout(Duration::from_secs(3), access.press(window, label))
            .await
            .map_err(|_| "The selected app did not respond in time.".to_owned())?
            .map_err(|_| NATIVE_ERROR.to_owned());
    }
    x_request(move || window.focus()).await
}

pub(super) fn stop(lease: Uuid) {
    if super::wayland::is_wayland() {
        super::wayland::stop(lease);
        return;
    }
    let mut removed = None;
    if let Ok(mut state) = WINDOWS.lock()
        && state.active.as_ref().is_some_and(|share| share.id == lease)
        && let Some(share) = state.active.take()
    {
        share.window.revoked.store(true, Ordering::Release);
        removed = Some(share);
    }
    if let Some(removed) = removed {
        // Closing the last X connection releases any redirect even if the server
        // will no longer accept the window ID.
        drop(removed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires the isolated X11 GTK fixture and its AT-SPI bus"]
    async fn native_window_capture_and_press() {
        let result = std::path::PathBuf::from(
            std::env::var_os("LASCORIA_WINDOW_FIXTURE_RESULT").expect("isolated fixture result"),
        );
        assert!(!result.exists());
        async fn fixture_target() -> WindowTarget {
            targets()
                .await
                .unwrap()
                .into_iter()
                .find(|target| target.title == "Lascoria Computer Use Fixture")
                .expect("fixture is open and visible")
        }

        let dismissed = fixture_target().await.id;
        let refreshed = fixture_target().await.id;
        discard_targets(dismissed);
        assert!(
            WINDOWS
                .lock()
                .unwrap()
                .choices
                .iter()
                .any(|(id, _)| *id == refreshed)
        );
        discard_targets(refreshed);
        assert!(WINDOWS.lock().unwrap().choices.is_empty());
        assert!(pick(Uuid::new_v4(), false, Some(refreshed)).await.is_err());

        async fn pick_fixture(interacts: bool) -> Uuid {
            let target = fixture_target().await;
            let lease = Uuid::new_v4();
            assert_eq!(
                pick(lease, interacts, Some(target.id)).await.unwrap(),
                Some(target.title)
            );
            lease
        }

        let observe = pick_fixture(false).await;
        assert_eq!(scope(observe).await.unwrap().as_deref(), Some("observe"));
        let before = frame(observe)
            .await
            .unwrap()
            .expect("capture under XComposite");
        assert!(!control(observe, Some("Run check")).await.unwrap());
        assert!(!result.exists());
        stop(observe);
        assert_eq!(frame(observe).await.unwrap(), None);

        let interact = pick_fixture(true).await;
        assert_eq!(scope(interact).await.unwrap().as_deref(), Some("interact"));
        assert!(
            control(interact, None).await.unwrap(),
            "focus the selected window"
        );
        assert!(!control(interact, Some("No such button")).await.unwrap());
        assert!(control(interact, Some("Run check")).await.unwrap());
        for _ in 0..50 {
            if result.is_file() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(std::fs::read_to_string(result).unwrap(), "pressed\n");
        let after = frame(interact)
            .await
            .unwrap()
            .expect("capture after the action");
        assert_ne!(before, after);
        stop(interact);
        assert!(!control(interact, Some("Run check")).await.unwrap());
    }
}
