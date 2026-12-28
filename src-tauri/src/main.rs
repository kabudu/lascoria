#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod browser_companion;
mod computer_use;
mod drops;
mod editor;
mod folder_picker;
mod muse_setup;
mod notifications;
mod updates;
use serde_json::{Value, json};
use std::{path::PathBuf, process::Stdio};
use tauri::{Emitter, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{Duration, timeout},
};

fn directory() -> PathBuf {
    lascoria_runtime::state_dir()
}
async fn request(operation: &str, params: Value, id: String) -> Result<Value, String> {
    if ![
        "decision/status",
        "decision/result",
        "decision/configure",
        "decision/setKey",
        "decision/forgetKey",
        "decision/preview",
        "decision/evaluate",
        "decision/test",
        "decision/cancel",
        "decision/configureMode",
        "decision/feedback",
        "decision/metrics",
        "account/status",
        "account/login",
        "account/cancel",
        "account/logout",
        "account/setKey",
        "account/useKey",
        "account/forgetKey",
        "workspace/inspect",
        "workspace/changes",
        "workspace/stage",
        "workspace/files",
        "workspace/file",
        "workspace/run",
        "workspace/reusable",
        "workspace/commit",
        "workspace/discard",
        "workspace/delivery",
        "workspace/ship",
        "workspace/operations",
        "studio/edit",
        "studio/runtime",
        "studio/insert",
        "studio/recall",
        "creative/assets",
        "creative/job",
        "architecture/read",
        "agent/library",
        "agent/catalog",
        "agent/probe",
        "architecture/intelligence",
        "architecture/source",
        "architecture/knowledge",
        "architecture/memory",
        "architecture/save",
        "workspace/overlap",
        "workspace/baseStatus",
        "workspace/basePreview",
        "workspace/baseApply",
        "workspace/baseStage",
        "workspace/baseFinish",
        "workspace/baseAbort",
        "handoff/list",
        "handoff/links",
        "handoff/preview",
        "handoff/save",
        "handoff/check",
        "mission/get",
        "mission/control",
        "mission/plan",
        "mission/advance",
        "mission/failed",
        "mission/save",
        "mission/launch",
        "mission/reopen",
        "mission/evidencePreview",
        "mission/accept",
        "mission/integrationPreview",
        "mission/assemble",
        "mission/conflictPreview",
        "mission/stage",
        "mission/continue",
        "mission/abort",
        "mission/abandon",
        "mission/reviewPreview",
        "mission/review",
        "mission/finding",
        "mission/resolveFinding",
        "mission/acceptReview",
        "mission/alternativeGet",
        "mission/alternativeCreate",
        "mission/alternativeStart",
        "mission/alternativeLaunch",
        "mission/alternativeCriteria",
        "mission/alternativeCheck",
        "mission/alternativeReview",
        "mission/alternativeChoose",
        "mission/alternativeClose",
        "mission/alternativeRerun",
        "workspace/push",
        "workspace/pullRequest",
        "session/archive",
        "session/rename",
        "workspace/outcome",
        "project/list",
        "project/save",
        "status",
        "diagnostics",
        "models",
        "usage",
        "usage/latest",
        "usage/history",
        "skills",
        "setModel",
        "setEffort",
        "permissions",
        "browserSetupRead",
        "browserSetupStart",
        "computer/open",
        "computer/close",
        "computer/next",
        "computer/frame",
        "computer/actionResult",
        "browser/linkedBind",
        "browser/linkedPoll",
        "browser/linkedApprove",
        "browser/linkedResult",
        "browser/linkedEnd",
        "browser/reproductionSave",
        "browser/reproductionList",
        "browser/reproductionCompare",
        "browser/projectCheckList",
        "browser/projectCheckRemove",
        "browser/projectCheckPromote",
        "browser/projectCheckPrepare",
        "browser/projectCheckResult",
        "browser/projectCheckCancel",
        "browser/projectCheckStatus",
        "browser/projectCheckExportPreview",
        "browser/projectCheckExport",
        "browser/reproductionResult",
        "browser/reproductionSnapshots",
        "browser/reproductionVerifiedResult",
        "browser/screenshotAdd",
        "browser/screenshotList",
        "browser/screenshotRead",
        "browser/screenshotRemove",
        "permissionPreflight",
        "setPermissionProfile",
        "setApprovalMode",
        "compact",
        "agentControl",
        "agentInventory",
        "start",
        "turn",
        "steer",
        "cancel",
        "decide",
        "answer",
        "resume",
        "stop",
        "transcript",
        "output",
        "presentation/get",
        "presentation/save",
        "relay/get",
        "relay/markViewed",
        "relay/draftsGet",
        "relay/draftSave",
        "relay/connect",
        "relay/workspaceTrust",
        "relay/disconnect",
        "relay/send",
        "relay/deliver",
        "drafts/get",
        "drafts/save",
        "artifact/capture",
        "artifact/check",
        "artifact/read",
        "review/list",
        "evidence/record",
        "storage/scan",
        "storage/clean",
        "data/summary",
        "data/backup",
        "data/export",
        "data/import",
        "data/restore",
        "data/cancelRestore",
        "data/dismissRecovery",
        "data/removeArchived",
        "data/compact",
        "data/transcript",
        "search",
        "attachment/begin",
        "attachment/append",
        "attachment/finish",
        "attachment/discard",
        "attachment/list",
        "support/preview",
        "support/save",
    ]
    .contains(&operation)
    {
        return Err("Unsupported operation".into());
    }
    let root = directory();
    let token = tokio::fs::read_to_string(root.join("token"))
        .await
        .map_err(|e| e.to_string())?;
    let payload = json!({"version":1,"token":token,"id":id,"operation":operation,"params":params})
        .to_string()
        + "\n";
    if payload.len() > 65536 {
        return Err("Request exceeds budget".into());
    }
    let duration = if operation == "status" {
        Duration::from_millis(1500)
    } else if (cfg!(windows) && operation == "start")
        || (operation == "agentControl"
            && matches!(
                params["action"].as_str(),
                Some("session/fork" | "session/sideChat")
            ))
    {
        // A cold SDK host and session can take most of the supervisor's 60s envelope.
        Duration::from_secs(65)
    } else if ["decision/evaluate", "decision/test"].contains(&operation) {
        // Vault (10s), two capture checks (10s each) and HTTP (20s), plus IPC overhead.
        Duration::from_secs(65)
    } else if matches!(
        operation,
        "workspace/delivery" | "workspace/ship" | "workspace/operations"
    ) || operation.starts_with("workspace/base")
    {
        // A remote and a GitHub check (20s each); the supervisor bounds it at 55 seconds.
        Duration::from_secs(65)
    } else if operation.starts_with("storage/") {
        Duration::from_secs(60)
    } else if operation.starts_with("data/") && operation != "data/summary" {
        // Backups copy the whole journal; the supervisor bounds this at 280 seconds.
        Duration::from_secs(300)
    } else {
        Duration::from_secs(30)
    };
    let result = timeout(duration, async {
        let mut stream = lascoria_runtime::platform::connect(&root).await?;
        stream.write_all(payload.as_bytes()).await?;
        let mut data = Vec::new();
        stream
            .take(40 * 1024 * 1024 + 1)
            .read_to_end(&mut data)
            .await?;
        if data.len() > 40 * 1024 * 1024 {
            return Err(std::io::Error::other("Response exceeds budget"));
        }
        Ok::<_, std::io::Error>(data)
    })
    .await
    .map_err(|_| {
        "Operation timed out; outcome unknown. Refresh the command journal before retrying."
            .to_string()
    })?
    .map_err(|e| e.to_string())?;
    let mut response: Value = serde_json::from_slice(&result).map_err(|e| e.to_string())?;
    if let Some(error) = response["error"].as_str() {
        return Err(error.into());
    }
    Ok(response
        .get_mut("result")
        .map(Value::take)
        .unwrap_or(Value::Null))
}
#[tauri::command]
async fn supervisor_request(operation: String, params: Value, id: String) -> Result<Value, String> {
    if matches!(
        operation.as_str(),
        "browser/linkedApprove" | "browser/linkedResult"
    ) {
        return Err("Approve the click using the linked Browser card".into());
    }
    if operation.starts_with("computer/") {
        return Err("Open Computer Use in Lascoria".into());
    }
    if matches!(
        operation.as_str(),
        "browser/reproductionSave"
            | "browser/reproductionResult"
            | "browser/reproductionSnapshots"
            | "browser/reproductionVerifiedResult"
            | "browser/projectCheckPrepare"
            | "browser/projectCheckResult"
            | "browser/projectCheckCancel"
            | "browser/projectCheckExport"
    ) {
        return Err("Review the replay result in the Browser card before saving.".into());
    }
    if operation == "browser/screenshotAdd" {
        return Err("Choose the screenshot using the file picker".into());
    }
    request(&operation, params, id).await
}

#[tauri::command]
async fn save_browser_screenshot(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, folder_picker::FolderPicker>,
    session_id: String,
    turn_id: String,
    artifact_id: String,
    id: String,
) -> Result<Value, String> {
    let path = folder_picker::pick_file(
        &window,
        &picker,
        "Save screenshot to browser evidence",
        "Screenshots",
        &["png", "jpg", "jpeg"],
    )
    .await?;
    let Some(path) = path else {
        return Ok(Value::Null);
    };
    request(
        "browser/screenshotAdd",
        json!({"sessionId":session_id,"turnId":turn_id,"artifactId":artifact_id,"path":path}),
        id,
    )
    .await
}
#[tauri::command]
async fn connect_supervisor(app: tauri::AppHandle) -> Result<Value, String> {
    static CONNECT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _connecting = CONNECT.lock().await;
    match request("status", json!({}), "desktop-connect".into()).await {
        Ok(status) => return Ok(status),
        // A running supervisor bound to another copy of the app: starting a second one cannot help.
        Err(error) if error.contains("Only the Lascoria app") => return Err(error),
        Err(_) => {}
    }
    let resources = app
        .path()
        .resource_dir()
        .map(|path| dunce::simplified(&path).to_owned())
        .map_err(|e| e.to_string())?
        .join("runtime");
    let binary = resources.join(lascoria_runtime::executable("constellation-supervisor"));
    if !binary.is_file() {
        return Err("Some app files are missing. Reinstall Lascoria.".into());
    }
    let mut cmd = std::process::Command::new(binary);
    // Binds supervisor control to this executable (security finding F1).
    let desktop = std::env::current_exe().map_err(|e| e.to_string())?;
    cmd.env("SCH_RESOURCES", &resources)
        .env("SCH_DESKTOP_EXE", dunce::simplified(&desktop))
        .env(
            "SCH_NODE",
            resources.join(lascoria_runtime::executable("node")),
        )
        .env("SCH_AUTH_MANAGED", "1")
        .env("SCH_PROVIDER", "meta")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Explicit local updater acceptance uses isolated Echo/controlled-provider state after
    // restart too. Production builds never honor this fixture authentication bypass.
    #[cfg(feature = "update-acceptance")]
    {
        let provider = std::env::var("SCH_PROVIDER").unwrap_or_else(|_| "echo".into());
        if !matches!(provider.as_str(), "echo" | "meta") {
            return Err("Unsupported local acceptance provider".into());
        }
        cmd.env("SCH_AUTH_MANAGED", "0")
            .env("SCH_PROVIDER", provider);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                if libc_setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x00000008 | 0x00000200);
    }
    let spawned_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Lascoria couldn’t start your workspace: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Ok(status) = request("status", json!({}), "desktop-connect".into()).await {
            return Ok(status);
        }
    }
    Err(startup_failure(spawned_at).unwrap_or_else(|| {
        "Lascoria's background service did not start. Quit and reopen Lascoria; if it keeps happening, restart your computer.".into()
    }))
}

/// R7: the reason the supervisor gave for not starting, if it wrote one after `since`.
fn startup_failure(since: u128) -> Option<String> {
    let path = lascoria_runtime::state_dir().join("startup-error.json");
    let text = std::fs::read_to_string(path).ok()?;
    if text.len() > 4096 {
        return None;
    }
    let note: Value = serde_json::from_str(&text).ok()?;
    if note["atMillis"].as_u64()? < since as u64 {
        return None;
    }
    let message: String = note["message"].as_str()?.chars().take(500).collect();
    Some(format!(
        "Lascoria's background service could not start: {message}"
    ))
}
#[tauri::command]
async fn open_account_browser(url: String) -> Result<(), String> {
    // The host-provided verification URL is untrusted input, never a general shell command.
    if !url.starts_with("https://auth.meta.com/oauth/device/")
        || url.len() > 2048
        || !url.is_ascii()
        || url.contains(['\n', '\r', '\0'])
    {
        return Err("Muse returned an unsupported browser login address".into());
    }
    open_browser(url).await
}

#[tauri::command]
async fn open_provider_policy(url: String) -> Result<(), String> {
    if ![
        "https://help.typesafe.ai/articles/5974925716-how-is-submitted-data-used-or-retained",
        "https://docs.subq.ai/using-the-api/data-retention/",
        "https://developers.openai.com/api/docs/guides/your-data",
    ]
    .contains(&url.as_str())
    {
        return Err("Unsupported provider policy address".into());
    }
    open_browser(url).await
}

/// A pull request the supervisor reported, opened in the user's browser. Only
/// `https://github.com/<owner>/<repo>/pull/<number>` is accepted.
#[tauri::command]
async fn open_pull_request(url: String) -> Result<(), String> {
    if !pull_request_url(&url) {
        return Err("Unsupported pull request address".into());
    }
    open_browser(url).await
}

fn pull_request_url(url: &str) -> bool {
    let Some(path) = url.strip_prefix("https://github.com/") else {
        return false;
    };
    let parts: Vec<&str> = path.split('/').collect();
    let name = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s != "."
            && s != ".."
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    parts.len() == 4
        && name(parts[0])
        && name(parts[1])
        && parts[2] == "pull"
        && !parts[3].is_empty()
        && parts[3].len() <= 12
        && parts[3].bytes().all(|b| b.is_ascii_digit())
}

fn browser_preview_url(value: &str) -> Result<tauri::Url, String> {
    let invalid = || "Use a localhost preview without credentials or query parameters".to_string();
    if value.len() > 1024 || value.chars().any(char::is_control) {
        return Err(invalid());
    }
    let url = tauri::Url::parse(value).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https")
        || !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

#[tauri::command]
async fn open_browser_preview(url: String) -> Result<(), String> {
    open_browser(browser_preview_url(&url)?.to_string()).await
}

async fn open_browser(url: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        // ShellExecute opens the registered HTTPS handler without cmd.exe or Explorer parsing.
        let address: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
        let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                address.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
            )
        } as isize;
        if result <= 32 {
            return Err("Could not open your browser. Open the address manually".into());
        }
    }
    #[cfg(not(windows))]
    {
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tokio::process::Command::new(if cfg!(target_os = "macos") {
                "/usr/bin/open"
            } else {
                "xdg-open"
            })
            .arg(url)
            .kill_on_drop(true)
            .status(),
        )
        .await
        .map_err(|_| "Opening your browser timed out")?
        .map_err(|_| "Could not open your browser")?;
        if !result.success() {
            return Err("Could not open your browser".into());
        }
    }
    Ok(())
}
#[cfg(not(windows))]
fn system_folder_command(target: &std::path::Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    });
    #[cfg(target_os = "macos")]
    // Reveal rather than open: application-bundle directories must never launch.
    command.arg("-R");
    command.arg(target);
    command
}

/// Generic file associations can execute repository files. Only folders may use this fallback.
pub(crate) fn validate_system_folder(target: &std::path::Path) -> Result<(), String> {
    if !target.is_dir() {
        return Err(
            "Choose an editor in Settings to open files. The file manager opens folders only"
                .into(),
        );
    }
    Ok(())
}

/// Opens a local folder in the file manager, never a document's default handler.
pub(crate) async fn open_with_system(target: &std::path::Path) -> Result<(), String> {
    validate_system_folder(target)?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let path: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
        let verb: Vec<u16> = "explore".encode_utf16().chain(Some(0)).collect();
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                path.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
            )
        } as isize;
        if result <= 32 {
            return Err("Could not open the folder in your file manager".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let mut command = system_folder_command(target);
        let status = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            command.kill_on_drop(true).status(),
        )
        .await
        .map_err(|_| "Opening it timed out")?
        .map_err(|_| "Could not open the folder in your file manager")?;
        if !status.success() {
            return Err("Could not open the folder in your file manager".into());
        }
        Ok(())
    }
}
#[cfg(unix)]
unsafe extern "C" {
    #[link_name = "setsid"]
    fn libc_setsid() -> i32;
}
#[tauri::command]
fn finish_quit(app: tauri::AppHandle) {
    app.exit(0);
}
fn main() {
    // Diagnostic entry point exercises the exact native bridge without a WebView. Debug builds
    // only: in a release build it would let any program borrow the app's control authority.
    if cfg!(debug_assertions) && std::env::args().nth(1).as_deref() == Some("--bridge-json") {
        let input: Value = serde_json::from_str(&std::env::args().nth(2).expect("JSON required"))
            .expect("Invalid JSON");
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = runtime.block_on(request(
            input["operation"].as_str().unwrap(),
            input["params"].clone(),
            input["id"].as_str().unwrap_or("bridge-read").into(),
        ));
        match result {
            Ok(result) => println!("{}", json!({"result":result})),
            Err(error) => {
                println!("{}", json!({"error":error}));
                std::process::exit(1);
            }
        }
        return;
    }

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| {
            let menu = tauri::menu::Menu::default(app)?;
            if let Some(tauri::menu::MenuItemKind::Submenu(application)) = menu.items()?.first() {
                let check = tauri::menu::MenuItem::with_id(
                    app,
                    "check-updates",
                    "Check for Updates…",
                    true,
                    None::<&str>,
                )?;
                application.insert(&check, 1)?;
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "check-updates" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                let _ = app.emit("lascoria-check-updates", ());
            }
        });
    builder
        .plugin(tauri_plugin_dialog::init())
        // No capability grants its IPC commands; only notifications.rs can show one.
        .plugin(tauri_plugin_notification::init())
        // Its own IPC commands are not granted to the WebView; updates.rs drives it.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .manage(notifications::Notifier::default())
        .manage(folder_picker::FolderPicker::default())
        .manage(muse_setup::Setup::default())
        .manage(drops::Drops::default())
        .manage(browser_companion::Companion::default())
        .manage(computer_use::ComputerUse::default())
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::DragDrop(drop) => {
                drops::on_event(window, &window.state::<drops::Drops>(), drop);
            }
            tauri::WindowEvent::Destroyed => {
                let state = window.state::<computer_use::ComputerUse>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = computer_use::stop(&state, None).await;
                });
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            drops::read_dropped,
            supervisor_request,
            connect_supervisor,
            folder_picker::pick_workspace_folder,
            folder_picker::pick_backup_destination,
            folder_picker::pick_backup_file,
            save_browser_screenshot,
            folder_picker::pick_transcript_destination,
            folder_picker::export_project_browser_test,
            folder_picker::export_usage,
            folder_picker::pick_support_report_destination,
            editor::list_editors,
            editor::pick_editor_application,
            editor::open_in_editor,
            open_browser_preview,
            computer_use::computer_use_status,
            computer_use::computer_use_set_enabled,
            computer_use::computer_use_request_accessibility,
            computer_use::computer_use_share,
            computer_use::computer_use_targets,
            computer_use::computer_use_discard_targets,
            computer_use::computer_use_stop,
            computer_use::computer_use_focus,
            browser_companion::browser_preview_enabled,
            browser_companion::studio::studio_frame,
            browser_companion::browser_preview_set_enabled,
            browser_companion::browser_tab_begin,
            browser_companion::browser_tab_observe,
            browser_companion::browser_tab_focus,
            browser_companion::browser_tab_end,
            browser_companion::browser_tab_check,
            browser_companion::browser_tab_record,
            browser_companion::browser_tab_replay,
            browser_companion::browser_reproduction_save,
            browser_companion::browser_reproduction_replay,
            browser_companion::browser_reproduction_verify,
            browser_companion::browser_project_check_run,
            updates::update_status,
            updates::open_update_changelog,
            updates::update_check,
            updates::update_download,
            updates::update_cancel,
            updates::update_install,
            open_account_browser,
            open_provider_policy,
            open_pull_request,
            notifications::notify_attention,
            notifications::notify_test,
            finish_quit,
            muse_setup::runtime_status,
            muse_setup::runtime_select,
            muse_setup::runtime_install,
            muse_setup::runtime_cancel
        ])
        .build(tauri::generate_context!())
        .expect("Tauri application failed")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event
                && code.is_none()
                && !app.webview_windows().is_empty()
            {
                api.prevent_exit();
                let _ = app.emit("lascoria-before-quit", ());
            }
        });
}

#[cfg(test)]
mod pull_request_tests {
    #[test]
    fn browser_preview_opens_only_validated_local_addresses() {
        assert!(super::browser_preview_url("http://localhost:3000/cart").is_ok());
        assert!(super::browser_preview_url("http://[::1]:8080").is_ok());
        for value in [
            "http://localhost.example/",
            "http://localhost@example.com/",
            "http://someone@localhost/",
            "http://localhost/?token=value",
            "http://localhost:0/",
            "file:///tmp/demo",
        ] {
            assert!(super::browser_preview_url(value).is_err(), "{value}");
        }
    }

    #[test]
    fn only_github_pull_request_addresses_open() {
        assert!(super::pull_request_url("https://github.com/o/r/pull/7"));
        for bad in [
            "http://github.com/o/r/pull/7",
            "https://github.com/o/r/pull/7/files",
            "https://github.com.evil/o/r/pull/7",
            "https://github.com/o/../pull/7",
            "https://github.com/o/r/pull/7?x=1",
            "https://github.com/o/r/issues/7",
            "file:///etc/passwd",
        ] {
            assert!(!super::pull_request_url(bad), "{bad}");
        }
    }
}
