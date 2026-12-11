//! Ephemeral browser preview transport. Only the desktop can create a link.
//! Its dedicated preview helper can publish pixels and deliver one approved action.
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header::{AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, HOST, ORIGIN},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use lascoria_runtime::browser_recipe::{Recipe, ReplayResult, STEP_LIMIT};
use serde::{Deserialize, Serialize};
use std::{
    convert::Infallible,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::Manager;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    process::{ChildStdin, Command},
    sync::oneshot,
    task::JoinHandle,
    time::{Duration, timeout},
};
use uuid::Uuid;

const FRAME_LIMIT: usize = 96 * 1024;
// The update can carry one frame and bounded recording labels with JSON escaping.
const EXCHANGE_LIMIT: usize = FRAME_LIMIT + 4096;
const PAIR_TIME: Duration = Duration::from_secs(120);
const VIEW_TIME: Duration = Duration::from_secs(8);
const SESSION_TIME: Duration = Duration::from_secs(60 * 60);
const COMPANION_TIME: Duration = Duration::from_secs(6);
const FRAME_TIME: Duration = Duration::from_secs(3);
const RECORD_TIME: Duration = Duration::from_secs(60);
const FOCUS_TIME: Duration = Duration::from_secs(4);
static REPLAY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const EXPIRED: &str = "Browser tab link ended. Link the tab again.";

#[derive(Default)]
pub(crate) struct Companion(Mutex<Option<Link>>);

struct Link {
    id: Uuid,
    inner: Arc<Mutex<Session>>,
    server: JoinHandle<()>,
    _preview_lifetime: ChildStdin,
    stop: Option<oneshot::Sender<()>>,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.server.abort();
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

struct Session {
    token: Uuid,
    startup_error: Option<String>,
    origin: String,
    created: Instant,
    viewed: Instant,
    last_exchange: Instant,
    client: Option<Uuid>,
    #[cfg(any(windows, target_os = "macos"))]
    browser_pid: Option<std::num::NonZeroU32>,
    frame: Option<(Instant, String)>,
    focus: Option<(Uuid, Instant)>,
    focus_result: Option<FocusResult>,
    page: String,
    check: Option<PendingCheck>,
    recording: Option<Recording>,
    replay_run: Option<Uuid>,
    failed_replay: Option<(Uuid, Recipe)>,
}

impl Session {
    fn expired(&self) -> bool {
        self.created.elapsed() >= SESSION_TIME
            || if self.client.is_some() {
                self.viewed.elapsed() >= VIEW_TIME || self.last_exchange.elapsed() >= COMPANION_TIME
            } else {
                self.created.elapsed() >= PAIR_TIME
            }
    }

    fn focus_request(&mut self) -> Option<Uuid> {
        if self.focus.is_some_and(|(_, at)| at.elapsed() >= FOCUS_TIME) {
            self.focus = None;
            self.focus_result = Some(FocusResult::Failed);
        }
        self.focus.map(|(id, _)| id)
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum FocusResult {
    Pending,
    Focused,
    Failed,
}

#[derive(Clone, Serialize)]
struct Check {
    id: Uuid,
    page: String,
    button: String,
    expected: String,
    #[serde(rename = "expiresAtMillis")]
    expires_at_millis: u64,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum RecordPhase {
    Starting,
    Recording,
    Finishing,
    Finished,
    Interrupted,
}

struct Recording {
    id: Uuid,
    deadline: Instant,
    phase: RecordPhase,
    steps: Vec<String>,
}

impl Recording {
    fn expire(&mut self) {
        if Instant::now() >= self.deadline
            && !matches!(self.phase, RecordPhase::Finished | RecordPhase::Interrupted)
        {
            self.phase = RecordPhase::Interrupted;
            self.steps.clear();
        }
    }

    fn accept(&mut self, receipt: RecordReceipt) -> Result<(), StatusCode> {
        self.expire();
        if receipt.id != self.id
            || matches!(self.phase, RecordPhase::Finished | RecordPhase::Interrupted)
        {
            return Ok(());
        }
        if receipt.phase == RecordPhase::Interrupted {
            self.phase = RecordPhase::Interrupted;
            self.steps.clear();
            return Ok(());
        }
        if receipt.steps.len() > STEP_LIMIT
            || !receipt.steps.starts_with(&self.steps)
            || receipt.steps.iter().any(|label| {
                label.is_empty()
                    || label.len() > 160
                    || label.trim() != label
                    || label.chars().any(char::is_control)
            })
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        match (self.phase, receipt.phase) {
            (RecordPhase::Starting, RecordPhase::Recording) => self.phase = RecordPhase::Recording,
            (RecordPhase::Recording | RecordPhase::Finishing, RecordPhase::Recording) => {}
            (RecordPhase::Finishing, RecordPhase::Finished) => self.phase = RecordPhase::Finished,
            _ => return Err(StatusCode::BAD_REQUEST),
        }
        self.steps = receipt.steps;
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordReceipt {
    id: Uuid,
    phase: RecordPhase,
    steps: Vec<String>,
}

#[derive(Serialize)]
struct RecordAction {
    id: Uuid,
    finish: bool,
}

struct PendingCheck {
    action: Check,
    deadline: Instant,
    result: Option<oneshot::Sender<CheckOutcome>>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CheckOutcome {
    Matched,
    NotMatched,
    Unavailable,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CheckReceipt {
    id: Uuid,
    outcome: CheckOutcome,
}

#[derive(Serialize)]
pub(crate) struct Pairing {
    id: Uuid,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Observation {
    paired: bool,
    frame: Option<String>,
    focus_result: Option<FocusResult>,
    recording: Option<RecordObservation>,
}

#[derive(Serialize)]
struct RecordObservation {
    phase: RecordPhase,
    steps: Vec<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Exchange {
    Pair {
        client: Uuid,
        origin: String,
        #[cfg(any(windows, target_os = "macos"))]
        #[serde(rename = "browserPid")]
        browser_pid: Option<std::num::NonZeroU32>,
    },
    Update {
        client: Uuid,
        frame: Option<String>,
        receipt: Option<Receipt>,
        #[serde(rename = "checkReceipt")]
        check_receipt: Option<CheckReceipt>,
        recording: Option<RecordReceipt>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: Uuid,
    focused: bool,
}

#[derive(Serialize)]
struct Reply {
    focus: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    check: Option<Check>,
    #[serde(skip_serializing_if = "Option::is_none")]
    record: Option<RecordAction>,
}

fn permission_path() -> PathBuf {
    super::directory().join("browser-preview-enabled")
}

#[tauri::command]
pub(crate) fn browser_preview_enabled() -> bool {
    permission_path().is_file()
}

#[tauri::command]
pub(crate) fn browser_preview_set_enabled(
    state: tauri::State<'_, Companion>,
    enabled: bool,
) -> Result<(), String> {
    let mut link = state.0.lock().map_err(|_| EXPIRED)?;
    let path = permission_path();
    if enabled {
        std::fs::create_dir_all(super::directory())
            .and_then(|()| {
                std::fs::OpenOptions::new()
                    .create(true)
                    .truncate(false)
                    .write(true)
                    .open(path)
            })
            .map_err(|_| "Could not save browser permission.")?;
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Could not revoke browser permission.".into()),
        }
        link.take();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_tab_begin(
    app: tauri::AppHandle,
    state: tauri::State<'_, Companion>,
    url: String,
) -> Result<Pairing, String> {
    if !browser_preview_enabled() {
        return Err(
            "Enable browser previews in Settings to open a protected preview window.".into(),
        );
    }
    let page = super::browser_preview_url(&url)?;
    let origin = page.origin().ascii_serialization();
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|_| "Could not open the local browser companion link.")?;
    let address = listener
        .local_addr()
        .map_err(|_| "Could not read the local link address.")?;
    let id = Uuid::new_v4();
    let token = Uuid::new_v4();
    let now = Instant::now();
    let inner = Arc::new(Mutex::new(Session {
        token,
        startup_error: None,
        origin,
        created: now,
        viewed: now,
        last_exchange: now,
        client: None,
        #[cfg(any(windows, target_os = "macos"))]
        browser_pid: None,
        frame: None,
        focus: None,
        focus_result: None,
        page: page.to_string(),
        check: None,
        recording: None,
        replay_run: None,
        failed_replay: None,
    }));
    let (mut child, mut resources) = spawn_preview(&app)?;
    let mut input = child.stdin.take().ok_or("Browser preview unavailable.")?;
    let mut output = BufReader::new(child.stdout.take().ok_or("Browser preview unavailable.")?);
    let message =
        serde_json::json!({"port":address.port(),"token":token.simple().to_string(),"page":page});
    input
        .write_all(format!("{message}\n").as_bytes())
        .await
        .map_err(|_| "The browser preview helper closed during setup.")?;
    let mut link = state.0.lock().map_err(|_| EXPIRED)?;
    if !browser_preview_enabled() {
        return Err("Browser preview permission was turned off.".into());
    }
    let process_state = inner.clone();
    let (stop, stopped) = oneshot::channel();
    tokio::spawn(async move {
        let mut line = String::new();
        let waited = tokio::select! {
            result = async {
                let _ = output.read_line(&mut line).await;
                child.wait().await
            } => result.is_ok(),
            _ = stopped => {
                // Link drop closes stdin so the worker can tear down the browser.
                matches!(timeout(Duration::from_secs(4), child.wait()).await, Ok(Ok(_)))
            }
        };
        resources.finish_worker(&mut child, waited).await;
        drop(resources);
        if let Ok(mut current) = process_state.lock() {
            let missing = line.contains("Install Chrome, Edge or Chromium");
            current.startup_error = Some(
                if missing {
                    "Install Chrome, Edge or Chromium to open a Lascoria preview."
                } else {
                    "The preview window closed or could not load this address."
                }
                .into(),
            );
            current.frame = None;
            current.check.take();
        }
    });
    let server = tokio::spawn(serve(listener, address.to_string(), inner.clone()));
    link.replace(Link {
        id,
        inner,
        server,
        _preview_lifetime: input,
        stop: Some(stop),
    });
    Ok(Pairing { id })
}

#[cfg(unix)]
struct PreviewGroup(Option<i32>);

#[cfg(unix)]
impl Drop for PreviewGroup {
    fn drop(&mut self) {
        if let Some(group) = self.0 {
            // The positive ID came from the child placed in its own process group.
            unsafe {
                libc::kill(-group, libc::SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
type PreviewGroup = std::os::windows::io::OwnedHandle;

struct PreviewProfile {
    path: PathBuf,
    lease: Option<std::fs::File>,
    retired: bool,
}

impl PreviewProfile {
    fn new() -> std::io::Result<Self> {
        let root = super::directory().join("browser-qa");
        lascoria_runtime::platform::private_dir(&root)?;
        let lease = lascoria_runtime::platform::private_file(&root.join("profiles.lock"), false)?;
        lease.try_lock_shared().map_err(std::io::Error::other)?;
        let path = root.join(Uuid::new_v4().to_string());
        std::fs::create_dir(&path)?;
        Ok(Self {
            path,
            lease: Some(lease),
            retired: false,
        })
    }
}

impl Drop for PreviewProfile {
    fn drop(&mut self) {
        if std::fs::remove_dir_all(&self.path).is_ok() || !self.retired {
            return;
        }
        // Windows can retain handles briefly after the preview process exits. Hold
        // the original lease for retries, and mark only settled profiles as retired.
        let path = self.path.clone();
        let lease = self.lease.take();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let _lease = lease;
                for _ in 0..6 {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    match tokio::fs::remove_dir_all(&path).await {
                        Ok(()) => return,
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return,
                        Err(_) => {}
                    }
                }
                if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                    let marker = path.with_file_name(format!("retired-{name}.marker"));
                    let _ = tokio::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(marker)
                        .await;
                }
            });
        }
    }
}

// Field order terminates the process tree before releasing the private profile.
struct PreviewResources {
    group: Option<PreviewGroup>,
    _profile: PreviewProfile,
}

impl PreviewResources {
    async fn finish_worker(&mut self, child: &mut tokio::process::Child, reaped: bool) {
        let settled = if reaped {
            // On Unix the reaped process group ID can already be reused.
            #[cfg(unix)]
            if let Some(group) = &mut self.group {
                group.0 = None;
            }
            true
        } else {
            // Terminate the tree before reaping the worker. An uncertain outcome
            // still leaves the profile ineligible for later deletion.
            drop(self.group.take());
            let _ = child.start_kill();
            matches!(
                timeout(Duration::from_secs(2), child.wait()).await,
                Ok(Ok(_))
            )
        };
        self._profile.retired = settled;
    }
}

fn spawn_preview(
    app: &tauri::AppHandle,
) -> Result<(tokio::process::Child, PreviewResources), String> {
    let mut command = preview_worker(app)?;
    let profile =
        PreviewProfile::new().map_err(|_| "Could not create a private browser profile.")?;
    command.env("LASCORIA_PREVIEW_TEMP", &profile.path);
    #[cfg(unix)]
    command.process_group(0);
    let child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "The browser preview helper could not start.")?;
    #[cfg(unix)]
    let group = PreviewGroup(Some(
        child
            .id()
            .and_then(|pid| i32::try_from(pid).ok())
            .filter(|pid| *pid > 0)
            .ok_or("The browser preview process was unavailable.")?,
    ));
    #[cfg(windows)]
    let group = lascoria_runtime::process::attach_kill_on_close_job(&child)
        .map_err(|_| "Could not isolate the browser preview process.")?;
    Ok((
        child,
        PreviewResources {
            group: Some(group),
            _profile: profile,
        },
    ))
}

fn preview_worker(app: &tauri::AppHandle) -> Result<Command, String> {
    let runtime = app
        .path()
        .resource_dir()
        .map_err(|_| "Browser preview unavailable.")?
        .join("runtime");
    let mut command = Command::new(runtime.join(lascoria_runtime::executable("node")));
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .arg(runtime.join("workers/browser-preview-worker.js"))
        .env_remove("NODE_OPTIONS")
        .env_remove("HTTP_PROXY")
        .env_remove("HTTPS_PROXY")
        .env_remove("ALL_PROXY")
        .env_remove("NODE_USE_ENV_PROXY");
    Ok(command)
}

impl Companion {
    fn with_link<T>(&self, id: Uuid, f: impl FnOnce(&mut Session) -> T) -> Result<T, String> {
        let link = self.0.lock().map_err(|_| EXPIRED)?;
        let link = link.as_ref().filter(|link| link.id == id).ok_or(EXPIRED)?;
        let mut current = link.inner.lock().map_err(|_| EXPIRED)?;
        if let Some(error) = &current.startup_error {
            return Err(error.clone());
        }
        if current.expired() {
            return Err(EXPIRED.into());
        }
        Ok(f(&mut current))
    }
}

#[tauri::command]
pub(crate) fn browser_tab_observe(
    state: tauri::State<'_, Companion>,
    id: Uuid,
) -> Result<Observation, String> {
    state.with_link(id, |current| {
        current.viewed = Instant::now();
        current.focus_request();
        Observation {
            paired: current.client.is_some(),
            frame: current
                .frame
                .as_ref()
                .filter(|(at, _)| at.elapsed() < FRAME_TIME)
                .map(|(_, frame)| frame.clone()),
            focus_result: current.focus_result,
            recording: current.recording.as_mut().map(|record| {
                record.expire();
                RecordObservation {
                    phase: record.phase,
                    steps: record.steps.clone(),
                }
            }),
        }
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RecordControl {
    Start,
    Finish,
    Discard,
}

#[tauri::command]
pub(crate) fn browser_tab_record(
    state: tauri::State<'_, Companion>,
    id: Uuid,
    control: RecordControl,
) -> Result<(), String> {
    state.with_link(id, |current| {
        match control {
            RecordControl::Start => {
                if let Some(recording) = current.recording.as_mut() {
                    recording.expire();
                }
                if current.client.is_none()
                    || current
                        .recording
                        .as_ref()
                        .is_some_and(|recording| recording.phase != RecordPhase::Interrupted)
                    || current.check.is_some()
                    || current.replay_run.is_some()
                {
                    return Err("Finish or discard the current browser action first.".into());
                }
                current.failed_replay = None;
                current.recording = Some(Recording {
                    id: Uuid::new_v4(),
                    deadline: Instant::now() + RECORD_TIME,
                    phase: RecordPhase::Starting,
                    steps: Vec::new(),
                });
            }
            RecordControl::Finish => {
                let record = current.recording.as_mut().ok_or("Start recording first.")?;
                record.expire();
                if record.phase != RecordPhase::Recording {
                    return Err("There is no active recording to finish.".into());
                }
                record.phase = RecordPhase::Finishing;
            }
            RecordControl::Discard => {
                current.recording = None;
                current.replay_run = None;
                current.failed_replay = None;
            }
        }
        Ok(())
    })?
}

#[derive(Deserialize)]
struct ReplayReply {
    replay: ReplayResult,
}

#[tauri::command]
pub(crate) async fn browser_tab_replay(
    app: tauri::AppHandle,
    state: tauri::State<'_, Companion>,
    id: Uuid,
    selected: Vec<usize>,
    expected: String,
) -> Result<ReplayResult, String> {
    if selected.is_empty()
        || selected.len() > STEP_LIMIT
        || selected.windows(2).any(|indices| indices[0] >= indices[1])
    {
        return Err("Select the steps and enter the expected text.".into());
    }
    let run_id = Uuid::new_v4();
    let (page, recipe) = state.with_link(id, |current| {
        let recording = current
            .recording
            .as_ref()
            .filter(|record| record.phase == RecordPhase::Finished && current.replay_run.is_none())
            .ok_or_else(|| "Finish the recording before replaying it.".to_string())?;
        let steps = selected
            .into_iter()
            .map(|index| {
                recording
                    .steps
                    .get(index)
                    .cloned()
                    .ok_or_else(|| "The recording changed.".to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        let recipe = Recipe::new(steps, expected).map_err(|error| error.to_string())?;
        current.replay_run = Some(run_id);
        current.failed_replay = None;
        Ok::<_, String>((current.page.clone(), recipe))
    })??;
    let still_allowed =
        || state.with_link(id, |current| current.replay_run == Some(run_id)) == Ok(true);
    let result = run_replay(&app, page, &recipe, still_allowed).await;
    let published = state.with_link(id, |current| {
        if current.replay_run != Some(run_id) {
            return false;
        }
        current.replay_run = None;
        if matches!(result, Ok(ReplayResult::Failed { .. })) {
            current.failed_replay = Some((run_id, recipe));
        }
        true
    })?;
    if !published {
        return Err("This replay was cancelled.".into());
    }
    result
}

#[tauri::command]
pub(crate) async fn browser_reproduction_save(
    state: tauri::State<'_, Companion>,
    id: Uuid,
    session_id: String,
    source_turn_id: String,
    problem: String,
) -> Result<serde_json::Value, String> {
    let params = state
        .with_link(id, |current| {
            current.failed_replay.as_ref().map(|(replay_id, recipe)| {
                serde_json::json!({
                    "sessionId":session_id, "sourceTurnId":source_turn_id, "replayId":replay_id,
                    "url":current.page, "recipe":recipe, "problem":problem,
                })
            })
        })?
        .ok_or("Replay the recorded check before saving it.")?;
    super::request(
        "browser/reproductionSave",
        params,
        Uuid::new_v4().to_string(),
    )
    .await
}

#[tauri::command]
pub(crate) async fn browser_reproduction_replay(
    app: tauri::AppHandle,
    session_id: String,
    url: String,
) -> Result<serde_json::Value, String> {
    if !browser_preview_enabled() {
        return Err("Enable browser previews in Settings to replay this check.".into());
    }
    let page = super::browser_preview_url(&url)?.to_string();
    let check = super::request(
        "browser/reproductionCompare",
        serde_json::json!({"sessionId":session_id}),
        Uuid::new_v4().to_string(),
    )
    .await?;
    let recipe: Recipe = serde_json::from_value(check["check"]["recipe"].clone())
        .map_err(|_| "The saved check could not be read.")?;
    recipe.validate().map_err(|error| error.to_string())?;
    let result = run_replay(&app, page.clone(), &recipe, browser_preview_enabled).await?;
    super::request(
        "browser/reproductionResult",
        serde_json::json!({"id":check["check"]["id"],"sessionId":session_id,"url":page,"result":result}),
        Uuid::new_v4().to_string(),
    ).await
}

#[tauri::command]
pub(crate) async fn browser_reproduction_verify(
    app: tauri::AppHandle,
    session_id: String,
    folder: String,
) -> Result<serde_json::Value, String> {
    let _permit = REPLAY
        .try_lock()
        .map_err(|_| "A browser check is already running.")?;
    if !browser_preview_enabled() {
        return Err("Enable browser previews in Settings to compare these revisions.".into());
    }
    let mut prepared = super::request(
        "browser/reproductionSnapshots",
        serde_json::json!({"sessionId":session_id,"folder":folder}),
        Uuid::new_v4().to_string(),
    )
    .await?;
    let recipe: Recipe = serde_json::from_value(prepared["recipe"].take())
        .map_err(|_| "The saved check could not be read.")?;
    recipe.validate().map_err(|error| error.to_string())?;
    let path = prepared["path"].take();
    let mut run = async |name: &str| {
        let message = serde_json::json!({
            "snapshot":{"path":path,"assets":prepared[name]["assets"].take()}, "replay":recipe,
        });
        replay_message(&app, message, &recipe, browser_preview_enabled).await
    };
    let before = run("before").await?;
    let after = run("after").await?;
    super::request(
        "browser/reproductionVerifiedResult",
        serde_json::json!({
            "sessionId":session_id,"runId":prepared["runId"],"before":before,"after":after,
        }),
        Uuid::new_v4().to_string(),
    )
    .await
}

#[tauri::command]
pub(crate) async fn browser_project_check_run(
    app: tauri::AppHandle,
    project_id: Uuid,
    check_id: Uuid,
    session_id: Uuid,
) -> Result<serde_json::Value, String> {
    let _permit = REPLAY
        .try_lock()
        .map_err(|_| "A browser check is already running.")?;
    if !browser_preview_enabled() {
        return Err("Enable browser previews in Settings to run project checks.".into());
    }
    let mut prepared = super::request(
        "browser/projectCheckPrepare",
        serde_json::json!({"projectId":project_id,"checkId":check_id,"sessionId":session_id}),
        Uuid::new_v4().to_string(),
    )
    .await?;
    let run_id = prepared["runId"].take();
    let replay = async {
        let recipe: Recipe = serde_json::from_value(prepared["recipe"].take())
            .map_err(|_| "The saved check could not be read.")?;
        recipe.validate().map_err(|error| error.to_string())?;
        let message = serde_json::json!({
            "snapshot":{"path":prepared["path"].take(),"assets":prepared["snapshot"]["assets"].take()},
            "replay":recipe,
        });
        let result = replay_message(&app, message, &recipe, browser_preview_enabled).await?;
        super::request(
            "browser/projectCheckResult",
            serde_json::json!({"runId":run_id,"result":result}),
            Uuid::new_v4().to_string(),
        )
        .await
    }
    .await;
    if replay.is_err() {
        let _ = super::request(
            "browser/projectCheckCancel",
            serde_json::json!({"runId":run_id}),
            Uuid::new_v4().to_string(),
        )
        .await;
    }
    replay
}

async fn run_replay(
    app: &tauri::AppHandle,
    page: String,
    recipe: &Recipe,
    still_allowed: impl Fn() -> bool,
) -> Result<ReplayResult, String> {
    let _permit = REPLAY
        .try_lock()
        .map_err(|_| "A browser check is already running.")?;
    replay_message(
        app,
        serde_json::json!({"page":page,"replay":recipe}),
        recipe,
        still_allowed,
    )
    .await
}

async fn replay_message(
    app: &tauri::AppHandle,
    message: serde_json::Value,
    recipe: &Recipe,
    still_allowed: impl Fn() -> bool,
) -> Result<ReplayResult, String> {
    if !still_allowed() {
        return Err("Browser preview permission changed.".into());
    }
    let (mut child, mut resources) = spawn_preview(app)?;
    let mut input = child.stdin.take().ok_or("Browser replay unavailable.")?;
    let output = child.stdout.take().ok_or("Browser replay unavailable.")?;
    let work = async {
        let mut reply = Vec::new();
        input.write_all(format!("{message}\n").as_bytes()).await?;
        output.take(4097).read_to_end(&mut reply).await?;
        Ok::<_, std::io::Error>(reply)
    };
    let revoked = async {
        while still_allowed() {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    };
    let result = tokio::select! {
        result = timeout(Duration::from_secs(34), work) => result
            .map_err(|_| "The browser replay timed out.")
            .and_then(|response| response.map_err(|_| "The browser replay was interrupted.")),
        () = revoked => Err("The preview closed before replay finished."),
    };
    drop(input);
    let reaped = matches!(
        timeout(Duration::from_secs(4), child.wait()).await,
        Ok(Ok(_))
    );
    resources.finish_worker(&mut child, reaped).await;
    let response = result?;
    if !still_allowed() {
        return Err("The preview closed before replay finished.".into());
    }
    if response.len() > 4096 {
        return Err("The browser replay returned too much data.".into());
    }
    let reply = serde_json::from_slice::<ReplayReply>(&response).map_err(
        |_| "The browser could not replay this preview. Check the address and try again.",
    )?;
    if !reply.replay.matches(recipe) {
        return Err("The browser returned an incomplete replay result.".into());
    }
    Ok(reply.replay)
}

#[cfg(windows)]
fn focus_preview_window(pid: std::num::NonZeroU32) -> bool {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::{
            EnumWindows, GW_OWNER, GetClassNameW, GetWindow, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible, SW_RESTORE, SetForegroundWindow, ShowWindowAsync,
        },
    };

    struct Search {
        pid: u32,
        window: HWND,
        ambiguous: bool,
    }

    unsafe extern "system" fn find_window(window: HWND, context: LPARAM) -> i32 {
        // EnumWindows invokes this callback synchronously with the live Search pointer.
        let search = unsafe { &mut *(context as *mut Search) };
        let mut owner_pid = 0;
        let mut class = [0_u16; 32];
        // These calls inspect only the handle supplied by EnumWindows.
        unsafe {
            GetWindowThreadProcessId(window, &mut owner_pid);
            if owner_pid != search.pid
                || IsWindowVisible(window) == 0
                || !GetWindow(window, GW_OWNER).is_null()
            {
                return 1;
            }
            let length = GetClassNameW(window, class.as_mut_ptr(), 32);
            if class
                .get(..length as usize)
                .is_some_and(|name| name.iter().copied().eq("Chrome_WidgetWin_1".encode_utf16()))
            {
                search.ambiguous = !search.window.is_null();
                search.window = window;
                return i32::from(!search.ambiguous);
            }
        }
        1
    }

    let mut search = Search {
        pid: pid.get(),
        window: std::ptr::null_mut(),
        ambiguous: false,
    };
    // No HWND is stored across requests. The foreground app makes this call in
    // response to the user's click, leaving Windows in charge of activation.
    unsafe {
        EnumWindows(Some(find_window), &mut search as *mut Search as LPARAM);
        if search.window.is_null() || search.ambiguous {
            return false;
        }
        let mut owner_pid = 0;
        GetWindowThreadProcessId(search.window, &mut owner_pid);
        if owner_pid != search.pid {
            return false;
        }
        if IsIconic(search.window) != 0 {
            ShowWindowAsync(search.window, SW_RESTORE);
        }
        SetForegroundWindow(search.window) != 0
    }
}

#[tauri::command]
pub(crate) async fn browser_tab_focus(
    app: tauri::AppHandle,
    state: tauri::State<'_, Companion>,
    id: Uuid,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    #[cfg(target_os = "macos")]
    {
        let owner = state
            .with_link(id, |current| current.browser_pid)?
            .and_then(|pid| i32::try_from(pid.get()).ok())
            .ok_or("The preview window is unavailable.")?;
        let (send, receive) = oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            if send.is_closed()
                || handle
                    .state::<Companion>()
                    .with_link(id, |link| link.browser_pid)
                    .ok()
                    .flatten()
                    .and_then(|pid| i32::try_from(pid.get()).ok())
                    != Some(owner)
            {
                return;
            }
            unsafe extern "C" {
                fn lascoria_browser_activate(owner: libc::pid_t) -> bool;
            }
            // owner is the validated positive PID of this link's private browser.
            // AppKit activation must run on the owning GUI thread.
            let _ = send.send(unsafe { lascoria_browser_activate(owner) });
        })
        .map_err(|_| "Could not focus the preview window.")?;
        if !timeout(Duration::from_secs(2), receive)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or(false)
        {
            return Err(
                "macOS could not bring the preview forward. Select its window to continue.".into(),
            );
        }
    }
    state.with_link(id, |current| {
        if current.client.is_none() {
            return Err("Link a browser tab first.".into());
        }
        #[cfg(windows)]
        if !current.browser_pid.is_some_and(focus_preview_window) {
            return Err(
                "Windows could not bring the preview forward. Select it in the taskbar.".into(),
            );
        }
        if current.focus_request().is_none() {
            current.focus = Some((Uuid::new_v4(), Instant::now()));
            current.focus_result = Some(FocusResult::Pending);
        }
        Ok(())
    })?
}

fn unix_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|duration| duration.as_millis().try_into().ok())
        .unwrap_or_default()
}

#[tauri::command]
pub(crate) async fn browser_tab_check(
    state: tauri::State<'_, Companion>,
    id: Uuid,
    request_id: Uuid,
    approve: bool,
) -> Result<(), String> {
    let params = serde_json::json!({"linkId":id,"requestId":request_id,"approve":approve});
    let grant = super::request("browser/linkedApprove", params, Uuid::new_v4().to_string()).await?;
    if !approve {
        return Ok(());
    }
    let (send, receive) = oneshot::channel();
    let queued = state
        .with_link(id, |current| {
            if current.client.is_none()
                || current.check.is_some()
                || current.recording.is_some()
                || grant["url"] != current.page
            {
                return false;
            }
            let (Some(button), Some(expected)) =
                (grant["button"].as_str(), grant["expected"].as_str())
            else {
                return false;
            };
            current.check = Some(PendingCheck {
                action: Check {
                    id: request_id,
                    page: current.page.clone(),
                    button: button.to_owned(),
                    expected: expected.to_owned(),
                    expires_at_millis: unix_millis().saturating_add(4000),
                },
                deadline: Instant::now() + Duration::from_secs(5),
                result: Some(send),
            });
            true
        })
        .unwrap_or(false);
    let outcome = if queued {
        timeout(Duration::from_secs(5), receive)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or(CheckOutcome::Unavailable)
    } else {
        CheckOutcome::Unavailable
    };
    // Delivery is at most once. Report unknown delivery rather than clicking again.
    super::request(
        "browser/linkedResult",
        serde_json::json!({"linkId":id,"requestId":request_id,"outcome":outcome}),
        Uuid::new_v4().to_string(),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub(crate) fn browser_tab_end(state: tauri::State<'_, Companion>, id: Uuid) {
    if let Ok(mut link) = state.0.lock()
        && link.as_ref().is_some_and(|link| link.id == id)
    {
        link.take();
    }
}

async fn serve(listener: TcpListener, host: String, state: Arc<Mutex<Session>>) {
    let mut expiry = tokio::time::interval(Duration::from_secs(1));
    let mut clients = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            _ = expiry.tick() => {
                if state.lock().map_or(true, |mut current| {
                    if current.expired() {
                        current.frame = None;
                        true
                    } else {
                        false
                    }
                }) {
                    break;
                }
            }
            Some(_) = clients.join_next(), if !clients.is_empty() => {}
            result = listener.accept(), if clients.len() < 6 => {
                let Ok((stream, _)) = result else { break };
                let state = state.clone();
                let host = host.clone();
                clients.spawn(async move {
                    let connection = http1::Builder::new().keep_alive(false)
                        .max_headers(24).max_buf_size(16 * 1024)
                        .serve_connection(TokioIo::new(stream), service_fn(|request| {
                            exchange(request, &host, &state)
                        }));
                    let _ = timeout(Duration::from_secs(2), connection).await;
                });
            }
        }
    }
}

async fn exchange(
    request: Request<Incoming>,
    host: &str,
    state: &Mutex<Session>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let (status, body) = handle(request, host, state)
        .await
        .unwrap_or_else(|status| (status, Vec::new()));
    let mut response = Response::new(Full::new(Bytes::from(body)));
    *response.status_mut() = status;
    response.headers_mut().insert(
        CACHE_CONTROL,
        hyper::header::HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        CONTENT_TYPE,
        hyper::header::HeaderValue::from_static("application/json"),
    );
    Ok(response)
}

async fn handle(
    request: Request<Incoming>,
    host: &str,
    state: &Mutex<Session>,
) -> Result<(StatusCode, Vec<u8>), StatusCode> {
    if request.method() != Method::POST
        || request.uri().path_and_query().map(|p| p.as_str()) != Some("/v1/exchange")
    {
        return Err(StatusCode::NOT_FOUND);
    }
    let (headers, body) = request.into_parts();
    if headers.headers.get(HOST).and_then(|h| h.to_str().ok()) != Some(host)
        || headers
            .headers
            .get(CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            != Some("application/json")
    {
        return Err(StatusCode::FORBIDDEN);
    }
    // Browser requests cannot supply or suppress this header for cross-origin POSTs.
    // The token is passed to the bundled worker through its stdin only.
    if headers.headers.contains_key(ORIGIN) {
        return Err(StatusCode::FORBIDDEN);
    }
    let supplied = headers
        .headers
        .get(AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(StatusCode::FORBIDDEN)?;
    let token = state
        .lock()
        .map_err(|_| StatusCode::GONE)?
        .token
        .simple()
        .to_string();
    if supplied.len() != token.len()
        || supplied
            .bytes()
            .zip(token.bytes())
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            != 0
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let data = Limited::new(body, EXCHANGE_LIMIT)
        .collect()
        .await
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?
        .to_bytes();
    let input = serde_json::from_slice(&data).map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut current = state.lock().map_err(|_| StatusCode::GONE)?;
    let response = apply(&mut current, input)?;
    Ok((
        StatusCode::OK,
        serde_json::to_vec(&response).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?,
    ))
}

fn apply(current: &mut Session, input: Exchange) -> Result<Reply, StatusCode> {
    if current.expired() {
        return Err(StatusCode::GONE);
    }
    match input {
        Exchange::Pair {
            client,
            origin,
            #[cfg(any(windows, target_os = "macos"))]
            browser_pid,
        } if current.client.is_none() && origin == current.origin => {
            #[cfg(any(windows, target_os = "macos"))]
            {
                current.browser_pid = browser_pid;
            }
            current.client = Some(client);
            current.viewed = Instant::now();
        }
        Exchange::Update {
            client,
            frame,
            receipt,
            check_receipt,
            recording,
        } if current.client == Some(client) => {
            if let Some(receipt) = recording
                && let Some(record) = &mut current.recording
            {
                record.accept(receipt)?;
            }
            if let Some(frame) = frame {
                if !valid_frame(&frame) {
                    return Err(StatusCode::BAD_REQUEST);
                }
                current.frame = Some((Instant::now(), frame));
            }
            if let Some(receipt) = receipt
                && current.focus_request() == Some(receipt.id)
            {
                current.focus = None;
                current.focus_result = Some(if receipt.focused {
                    FocusResult::Focused
                } else {
                    FocusResult::Failed
                });
            }
            if let Some(receipt) = check_receipt
                && let Some(check) = &mut current.check
                && check.action.id == receipt.id
                && Instant::now() < check.deadline
                && let Some(result) = check.result.take()
            {
                let _ = result.send(receipt.outcome);
            }
        }
        _ => return Err(StatusCode::FORBIDDEN),
    }
    current.last_exchange = Instant::now();
    Ok(Reply {
        record: current.recording.as_mut().and_then(|record| {
            record.expire();
            matches!(
                record.phase,
                RecordPhase::Starting | RecordPhase::Recording | RecordPhase::Finishing
            )
            .then_some(RecordAction {
                id: record.id,
                finish: record.phase == RecordPhase::Finishing,
            })
        }),
        focus: current.focus_request(),
        check: current
            .check
            .as_ref()
            .filter(|check| check.result.is_some() && Instant::now() < check.deadline)
            .map(|check| check.action.clone()),
    })
}

fn valid_frame(frame: &str) -> bool {
    // A JPEG signature and a bounded base64 alphabet. Only the bundled helper
    // produces frames and the WebView always uses a fixed image/jpeg data URL.
    frame.starts_with("/9j/")
        && frame.len() <= FRAME_LIMIT
        && frame.len().is_multiple_of(4)
        && frame
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn fixture() -> Session {
        Session {
            token: Uuid::new_v4(),
            startup_error: None,
            origin: "http://localhost:3000".into(),
            created: Instant::now(),
            viewed: Instant::now(),
            last_exchange: Instant::now(),
            client: None,
            #[cfg(any(windows, target_os = "macos"))]
            browser_pid: None,
            frame: None,
            focus: None,
            focus_result: None,
            page: "http://localhost:3000/".into(),
            check: None,
            recording: None,
            replay_run: None,
            failed_replay: None,
        }
    }

    #[test]
    fn recording_can_only_finish_with_the_latest_matching_steps() {
        let id = Uuid::new_v4();
        let mut recording = Recording {
            id,
            deadline: Instant::now() + RECORD_TIME,
            phase: RecordPhase::Starting,
            steps: Vec::new(),
        };
        let receipt = |id, phase, steps: &[&str]| RecordReceipt {
            id,
            phase,
            steps: steps.iter().map(ToString::to_string).collect(),
        };

        recording
            .accept(receipt(
                Uuid::new_v4(),
                RecordPhase::Recording,
                &["Wrong tab"],
            ))
            .unwrap();
        assert_eq!(recording.steps, Vec::<String>::new());
        recording
            .accept(receipt(id, RecordPhase::Recording, &["Open details"]))
            .unwrap();
        assert_eq!(
            recording.accept(receipt(id, RecordPhase::Finished, &["Open details"])),
            Err(StatusCode::BAD_REQUEST)
        );
        recording.phase = RecordPhase::Finishing;
        assert_eq!(
            recording.accept(receipt(id, RecordPhase::Recording, &["Different button"])),
            Err(StatusCode::BAD_REQUEST)
        );
        recording
            .accept(receipt(
                id,
                RecordPhase::Finished,
                &["Open details", "Close"],
            ))
            .unwrap();
        recording
            .accept(receipt(id, RecordPhase::Interrupted, &[]))
            .unwrap();
        assert_eq!(recording.steps, ["Open details", "Close"]);
    }

    #[test]
    fn an_expired_recording_cannot_keep_or_publish_steps() {
        let mut recording = Recording {
            id: Uuid::new_v4(),
            deadline: Instant::now(),
            phase: RecordPhase::Finishing,
            steps: vec!["Open details".into()],
        };
        recording
            .accept(RecordReceipt {
                id: recording.id,
                phase: RecordPhase::Finished,
                steps: vec!["Open details".into(), "Close".into()],
            })
            .unwrap();
        assert!(recording.phase == RecordPhase::Interrupted);
        assert!(recording.steps.is_empty());
    }

    #[tokio::test]
    async fn authenticated_native_helper_controls_one_bounded_link() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let url = format!("http://{address}/v1/exchange");
        let state = Arc::new(Mutex::new(fixture()));
        let token = state.lock().unwrap().token.simple().to_string();
        let server = tokio::spawn(serve(listener, address.clone(), state.clone()));
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let request = async |origin: &str, token: &str, value: Value| {
            let mut request = http.post(&url);
            if !origin.is_empty() {
                request = request.header(ORIGIN, origin);
            }
            request
                .header(CONTENT_TYPE, "application/json")
                .bearer_auth(token)
                .body(value.to_string())
                .send()
                .await
                .unwrap()
        };
        let client = Uuid::new_v4();
        let pair = json!({ "kind": "pair", "client": client, "origin": "http://localhost:3000" });
        assert_eq!(
            request("http://localhost:3000", &token, pair.clone())
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            request("", "incorrect", pair.clone()).await.status(),
            StatusCode::FORBIDDEN
        );
        let mut wrong_preview = pair.clone();
        wrong_preview["origin"] = json!("http://localhost:3001");
        assert_eq!(
            request("", &token, wrong_preview).await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            request("", &token, pair.clone()).await.status(),
            StatusCode::OK
        );
        assert_eq!(
            request("", &token, pair).await.status(),
            StatusCode::FORBIDDEN
        );

        let focus = Uuid::new_v4();
        state.lock().unwrap().focus = Some((focus, Instant::now()));
        let update = json!({ "kind": "update", "client": client, "frame": "/9j/2Q==" });
        let mut wrong_client = update.clone();
        wrong_client["client"] = json!(Uuid::new_v4());
        assert_eq!(
            request("", &token, wrong_client).await.status(),
            StatusCode::FORBIDDEN
        );
        let mut oversized = update.clone();
        oversized["frame"] = json!("a".repeat(EXCHANGE_LIMIT + 1));
        assert_eq!(
            request("", &token, oversized).await.status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        let response = request("", &token, update).await;
        let body: Value = serde_json::from_slice(&response.bytes().await.unwrap()).unwrap();
        assert_eq!(body["focus"], json!(focus));
        assert_eq!(state.lock().unwrap().frame.as_ref().unwrap().1, "/9j/2Q==");

        let mut receipt = json!({ "kind": "update", "client": client, "receipt": {
            "id": Uuid::new_v4(), "focused": true
        }});
        assert_eq!(
            request("", &token, receipt.clone()).await.status(),
            StatusCode::OK
        );
        assert_eq!(state.lock().unwrap().focus_request(), Some(focus));
        receipt["receipt"]["id"] = json!(focus);
        assert_eq!(request("", &token, receipt).await.status(), StatusCode::OK);
        assert!(matches!(
            state.lock().unwrap().focus_result,
            Some(FocusResult::Focused)
        ));

        state.lock().unwrap().viewed = Instant::now() - VIEW_TIME;
        assert!(
            apply(
                &mut state.lock().unwrap(),
                Exchange::Update {
                    client,
                    frame: None,
                    receipt: None,
                    check_receipt: None,
                    recording: None,
                }
            )
            .is_err()
        );
        server.abort();
    }
}
