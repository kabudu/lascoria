//! Native window authority lives in the desktop process and is never restored.
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Clone, Default)]
pub(crate) struct ComputerUse(Arc<Mutex<Option<Share>>>);

struct Share {
    id: Uuid,
    session_id: String,
    name: Option<String>,
    preview: Option<String>,
    interacts: bool,
    preview_requested: Option<Instant>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    supported: bool,
    window_list: bool,
    interaction_supported: bool,
    enabled: bool,
    session_id: Option<String>,
    name: Option<String>,
    preview: Option<String>,
    interacts: bool,
    accessibility_allowed: bool,
}

#[derive(serde::Serialize)]
pub(crate) struct WindowTarget {
    id: Uuid,
    title: String,
}

fn preference() -> std::path::PathBuf {
    super::directory().join("computer-use-enabled")
}

fn uses_wayland_portal() -> bool {
    #[cfg(target_os = "linux")]
    return wayland::is_wayland();
    #[cfg(not(target_os = "linux"))]
    false
}

#[tauri::command]
pub(crate) fn computer_use_status(
    state: tauri::State<'_, ComputerUse>,
    include_preview: bool,
) -> Result<Status, String> {
    let mut slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
    if let Some(share) = slot.as_mut() {
        share.preview_requested = include_preview.then(Instant::now);
    }
    let share = slot.as_ref();
    Ok(Status {
        supported: native::supported(),
        window_list: cfg!(any(target_os = "linux", windows)) && !uses_wayland_portal(),
        interaction_supported: !uses_wayland_portal(),
        accessibility_allowed: native::accessibility_allowed(),
        interacts: share.is_some_and(|share| share.interacts),
        enabled: preference().is_file(),
        session_id: share.map(|share| share.session_id.clone()),
        name: share.and_then(|share| share.name.clone()),
        preview: if include_preview {
            share.and_then(|share| share.preview.clone())
        } else {
            None
        },
    })
}

pub(crate) async fn stop(state: &ComputerUse, expected: Option<Uuid>) -> Result<(), String> {
    let share = {
        let mut slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
        if expected.is_some_and(|id| slot.as_ref().is_none_or(|share| share.id != id)) {
            return Ok(());
        }
        slot.take()
    };
    if let Some(share) = share {
        native::stop(share.id);
        supervisor("computer/close", json!({"lease":share.id})).await?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn computer_use_set_enabled(
    state: tauri::State<'_, ComputerUse>,
    enabled: bool,
) -> Result<(), String> {
    let path = preference();
    if enabled {
        if !native::supported() {
            return Err("Window sharing is unavailable on this desktop.".into());
        }
        std::fs::create_dir_all(super::directory())
            .and_then(|_| std::fs::File::create(path))
            .map_err(|_| "Could not save the Computer Use setting.".to_owned())?;
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Could not save the Computer Use setting.".into()),
        }
        stop(&state, None).await?;
    }
    Ok(())
}

async fn supervisor(
    operation: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    super::request(operation, params, Uuid::new_v4().to_string()).await
}

#[tauri::command]
pub(crate) async fn computer_use_stop(state: tauri::State<'_, ComputerUse>) -> Result<(), String> {
    stop(&state, None).await
}

#[tauri::command]
pub(crate) fn computer_use_request_accessibility(app: tauri::AppHandle) -> Result<(), String> {
    if !preference().is_file() || !native::supported() {
        return Err("Enable Computer Use in Settings first.".into());
    }
    #[cfg(target_os = "macos")]
    return app
        .run_on_main_thread(native::request_accessibility)
        .map_err(|_| "Could not open the macOS permission prompt.".into());
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("This desktop does not offer a separate permission prompt.".into())
    }
}

#[tauri::command]
pub(crate) async fn computer_use_targets(
    state: tauri::State<'_, ComputerUse>,
) -> Result<Vec<WindowTarget>, String> {
    #[cfg(any(target_os = "linux", windows))]
    static LIST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    #[cfg(any(target_os = "linux", windows))]
    let _listing = LIST.lock().await;
    if !preference().is_file()
        || !native::supported()
        || state
            .0
            .lock()
            .map_err(|_| "Window sharing unavailable")?
            .is_some()
    {
        return Err("Window selection is unavailable.".into());
    }
    #[cfg(any(target_os = "linux", windows))]
    {
        native::targets().await
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        Err("Use the system window picker.".into())
    }
}

#[tauri::command]
pub(crate) fn computer_use_discard_targets(id: Uuid) {
    #[cfg(any(target_os = "linux", windows))]
    native::discard_targets(id);
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = id;
}

#[tauri::command]
pub(crate) async fn computer_use_share(
    state: tauri::State<'_, ComputerUse>,
    session_id: String,
    generation: u64,
    interacts: bool,
    target: Option<Uuid>,
) -> Result<(), String> {
    let id = Uuid::new_v4();
    if interacts && uses_wayland_portal() {
        return Err("This desktop supports observing a shared window.".into());
    }
    if interacts && !native::accessibility_allowed() {
        return Err(
            "Allow Lascoria to control apps in macOS Privacy & Security, then try again.".into(),
        );
    }
    let session_id = Uuid::parse_str(&session_id)
        .map_err(|_| "Choose an active Muse session first")?
        .to_string();
    {
        let mut slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
        if !preference().is_file() || !native::supported() {
            return Err("Enable Computer Use in Settings first".into());
        }
        if slot.is_some() {
            return Err("Stop sharing the current window first".into());
        }
        *slot = Some(Share {
            id,
            session_id: session_id.clone(),
            name: None,
            preview: None,
            interacts,
            preview_requested: None,
        });
    }
    let result = async {
        let Some(name) = native::pick(id, interacts, target).await? else {
            return Ok(false);
        };
        if interacts && native::scope(id).await?.as_deref() != Some("interact") {
            return Err("This window could not be identified for interaction. Choose Observe or close the app’s other windows.".into());
        }
        let preview = native::frame(id).await?;
        if preview.is_none() {
            return Err("This window could not be captured. Choose a visible app window.".into());
        }
        supervisor(
            "computer/open",
            json!({"lease":id,"sessionId":session_id,"generation":generation,"interacts":interacts}),
        )
        .await?;
        let mut slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
        let share = slot
            .as_mut()
            .filter(|share| share.id == id && preference().is_file())
            .ok_or("Window sharing ended")?;
        share.name = Some(name.chars().take(80).collect());
        share.preview = preview;
        Ok(true)
    }
    .await;
    match result {
        Ok(true) => {
            let state = state.inner().clone();
            tauri::async_runtime::spawn(async move { serve(state, id).await });
            Ok(())
        }
        _ => {
            let _ = stop(&state, Some(id)).await;
            // Revocation may have beaten computer/open; close this lease even if the slot changed.
            let _ = supervisor("computer/close", json!({"lease":id})).await;
            result.map(|_| ())
        }
    }
}

#[tauri::command]
pub(crate) async fn computer_use_focus(state: tauri::State<'_, ComputerUse>) -> Result<(), String> {
    let id = state
        .0
        .lock()
        .map_err(|_| "Window sharing unavailable")?
        .as_ref()
        .filter(|share| share.interacts && share.name.is_some())
        .ok_or("There is no window open for interaction")?
        .id;
    if native::control(id, None).await? {
        Ok(())
    } else {
        Err("The shared window could not be focused. Open it directly or share it again.".into())
    }
}

async fn serve(state: ComputerUse, id: Uuid) {
    let run = async {
        let mut last_observation = None;
        loop {
            {
                let slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
                if !slot.as_ref().is_some_and(|share| share.id == id) || !preference().is_file() {
                    return Err::<(), String>("Window sharing ended".into());
                }
            }
            if native::scope(id).await?.is_none() {
                return Err("Window sharing ended".into());
            }
            let next = supervisor("computer/next", json!({"lease":id})).await?;
            if let Some(observation) = next["observation"].as_str() {
                if let Some(label) = next["button"].as_str() {
                    let current = native::frame(id).await?;
                    let matches = current.is_some() && last_observation.take() == current;
                    let success =
                        matches && native::control(id, Some(label)).await.unwrap_or(false);
                    supervisor(
                        "computer/actionResult",
                        json!({"lease":id,"observation":observation,"success":success}),
                    )
                    .await?;
                    continue;
                }
                let jpeg = native::frame(id)
                    .await?
                    .ok_or("Window screenshot unavailable")?;
                set_preview(&state, id, jpeg.clone())?;
                supervisor(
                    "computer/frame",
                    json!({"lease":id,"observation":observation,"jpeg":jpeg}),
                )
                .await?;
                last_observation = Some(jpeg);
            } else {
                let should_refresh = {
                    let slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
                    slot.as_ref().is_some_and(|share| {
                        share.id == id
                            && share
                                .preview_requested
                                .is_some_and(|seen| seen.elapsed() < Duration::from_secs(3))
                    })
                };
                if should_refresh {
                    let jpeg = native::frame(id)
                        .await?
                        .ok_or("Window screenshot unavailable")?;
                    set_preview(&state, id, jpeg)?;
                }
            }
        }
    };
    let _ = run.await;
    let _ = stop(&state, Some(id)).await;
}

fn set_preview(state: &ComputerUse, id: Uuid, jpeg: String) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|_| "Window sharing unavailable")?;
    let share = slot
        .as_mut()
        .filter(|share| share.id == id && preference().is_file())
        .ok_or("Window sharing ended")?;
    share.preview = Some(jpeg);
    Ok(())
}

#[cfg(target_os = "macos")]
mod native {
    use std::{
        collections::HashMap,
        ffi::{CStr, CString, c_char},
        sync::{
            LazyLock, Mutex,
            atomic::{AtomicU64, Ordering},
        },
        time::Duration,
    };
    use tokio::sync::oneshot;
    use uuid::Uuid;

    type Reply = extern "C" fn(u64, *const c_char);

    type ReplySender = oneshot::Sender<Option<String>>;
    static REQUEST_ID: AtomicU64 = AtomicU64::new(1);
    static REPLIES: LazyLock<Mutex<HashMap<u64, ReplySender>>> = LazyLock::new(Mutex::default);

    unsafe extern "C" {
        fn lascoria_window_supported() -> bool;
        fn lascoria_window_pick(request: u64, lease: *const c_char, interacts: bool, reply: Reply);
        fn lascoria_window_accessibility_allowed() -> bool;
        fn lascoria_window_request_accessibility();
        fn lascoria_window_control(
            request: u64,
            lease: *const c_char,
            label: *const c_char,
            reply: Reply,
        );
        fn lascoria_window_frame(request: u64, lease: *const c_char, reply: Reply);
        fn lascoria_window_active(request: u64, lease: *const c_char, reply: Reply);
        fn lascoria_window_stop(lease: *const c_char);
    }

    extern "C" fn reply(id: u64, text: *const c_char) {
        if let Ok(mut replies) = REPLIES.lock()
            && let Some(sender) = replies.remove(&id)
        {
            // SAFETY: The native callback owns a NUL-terminated UTF-8 buffer for this call.
            let value = (!text.is_null()).then(|| {
                unsafe { CStr::from_ptr(text) }
                    .to_string_lossy()
                    .into_owned()
            });
            let _ = sender.send(value);
        }
    }

    async fn call(
        lease: Uuid,
        wait: Duration,
        op: impl FnOnce(u64, *const c_char, Reply),
    ) -> Result<Option<String>, String> {
        let lease = CString::new(lease.to_string()).map_err(|_| "Invalid share identity")?;
        let id = REQUEST_ID.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = oneshot::channel();
        REPLIES
            .lock()
            .map_err(|_| "Window sharing unavailable")?
            .insert(id, sender);
        op(id, lease.as_ptr(), reply);
        let result = tokio::time::timeout(wait, receiver).await;
        if let Ok(mut replies) = REPLIES.lock() {
            replies.remove(&id);
        }
        result
            .map_err(|_| "Window sharing timed out".to_owned())?
            .map_err(|_| "Window sharing ended".to_owned())
    }

    pub(super) fn supported() -> bool {
        // SAFETY: This OS version query doesn't borrow or mutate the native capture state.
        unsafe { lascoria_window_supported() }
    }

    pub(super) fn accessibility_allowed() -> bool {
        // SAFETY: The permission query takes no pointers and does not prompt.
        unsafe { lascoria_window_accessibility_allowed() }
    }

    pub(super) fn request_accessibility() {
        // SAFETY: The request has no pointers or shared state and runs on the main thread.
        unsafe { lascoria_window_request_accessibility() };
    }

    pub(super) async fn pick(
        lease: Uuid,
        interacts: bool,
        target: Option<Uuid>,
    ) -> Result<Option<String>, String> {
        if target.is_some() {
            return Err("Use the system window picker.".into());
        }
        call(lease, Duration::from_secs(90), |id, lease, reply| {
            // SAFETY: Native code copies the lease before returning and replies by numeric ID.
            unsafe { lascoria_window_pick(id, lease, interacts, reply) }
        })
        .await
    }

    pub(super) async fn frame(lease: Uuid) -> Result<Option<String>, String> {
        call(lease, Duration::from_secs(5), |id, lease, reply| {
            // SAFETY: Native code copies the lease before returning and replies by numeric ID.
            unsafe { lascoria_window_frame(id, lease, reply) }
        })
        .await
    }

    pub(super) async fn scope(lease: Uuid) -> Result<Option<String>, String> {
        call(lease, Duration::from_secs(2), |id, lease, reply| {
            // SAFETY: Native code copies the lease before returning and replies by numeric ID.
            unsafe { lascoria_window_active(id, lease, reply) }
        })
        .await
    }

    pub(super) async fn control(lease: Uuid, label: Option<&str>) -> Result<bool, String> {
        let label = label
            .map(CString::new)
            .transpose()
            .map_err(|_| "Invalid button label")?;
        let result = call(lease, Duration::from_secs(3), |id, lease, reply| {
            let label = label
                .as_ref()
                .map_or(std::ptr::null(), |label| label.as_ptr());
            // SAFETY: The native function copies both strings before returning. Null means focus.
            unsafe { lascoria_window_control(id, lease, label, reply) }
        })
        .await?;
        Ok(result.is_some())
    }

    pub(super) fn stop(lease: Uuid) {
        if let Ok(lease) = CString::new(lease.to_string()) {
            // SAFETY: Native code copies the lease before returning.
            unsafe { lascoria_window_stop(lease.as_ptr()) };
        }
    }
}

#[cfg(windows)]
#[path = "computer_use/windows.rs"]
mod native;

#[cfg(target_os = "linux")]
#[path = "computer_use/linux.rs"]
mod native;

#[cfg(target_os = "linux")]
#[path = "computer_use/wayland.rs"]
mod wayland;

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
mod native {
    use uuid::Uuid;
    pub(super) const fn supported() -> bool {
        false
    }
    pub(super) fn accessibility_allowed() -> bool {
        false
    }
    pub(super) async fn pick(_: Uuid, _: bool, _: Option<Uuid>) -> Result<Option<String>, String> {
        Err("Window sharing is unavailable on this operating system".into())
    }
    pub(super) async fn frame(_: Uuid) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub(super) async fn scope(_: Uuid) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub(super) async fn control(_: Uuid, _: Option<&str>) -> Result<bool, String> {
        Ok(false)
    }
    pub(super) fn stop(_: Uuid) {}
}
