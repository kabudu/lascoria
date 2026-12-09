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
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    process::{ChildStdin, Command},
    sync::oneshot,
    task::JoinHandle,
    time::{Duration, timeout},
};
use uuid::Uuid;

const FRAME_LIMIT: usize = 96 * 1024;
const PAIR_TIME: Duration = Duration::from_secs(120);
const VIEW_TIME: Duration = Duration::from_secs(8);
const SESSION_TIME: Duration = Duration::from_secs(60 * 60);
const COMPANION_TIME: Duration = Duration::from_secs(6);
const FRAME_TIME: Duration = Duration::from_secs(3);
const FOCUS_TIME: Duration = Duration::from_secs(4);
const EXPIRED: &str = "Browser tab link ended. Link the tab again.";

#[derive(Default)]
pub(crate) struct Companion(Mutex<Option<Link>>);

struct Link {
    id: Uuid,
    inner: Arc<Mutex<Session>>,
    server: JoinHandle<()>,
    _preview_lifetime: ChildStdin,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.server.abort();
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
    #[cfg(windows)]
    browser_pid: Option<std::num::NonZeroU32>,
    frame: Option<(Instant, String)>,
    focus: Option<(Uuid, Instant)>,
    focus_result: Option<FocusResult>,
    page: String,
    check: Option<PendingCheck>,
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
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Exchange {
    Pair {
        client: Uuid,
        origin: String,
        #[cfg(windows)]
        #[serde(rename = "browserPid")]
        browser_pid: Option<std::num::NonZeroU32>,
    },
    Update {
        client: Uuid,
        frame: Option<String>,
        receipt: Option<Receipt>,
        #[serde(rename = "checkReceipt")]
        check_receipt: Option<CheckReceipt>,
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
        #[cfg(windows)]
        browser_pid: None,
        frame: None,
        focus: None,
        focus_result: None,
        page: page.to_string(),
        check: None,
    }));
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
    let mut child = command
        .arg(runtime.join("workers/browser-preview-worker.js"))
        .env_remove("NODE_OPTIONS")
        .env_remove("HTTP_PROXY")
        .env_remove("HTTPS_PROXY")
        .env_remove("ALL_PROXY")
        .env_remove("NODE_USE_ENV_PROXY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "The browser preview helper could not start.")?;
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
    tokio::spawn(async move {
        let mut line = String::new();
        let _ = output.read_line(&mut line).await;
        let _ = child.wait().await;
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
    });
    Ok(Pairing { id })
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
        }
    })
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
pub(crate) fn browser_tab_focus(
    state: tauri::State<'_, Companion>,
    id: Uuid,
) -> Result<(), String> {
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
            if current.client.is_none() || current.check.is_some() || grant["url"] != current.page {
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
    let data = Limited::new(body, FRAME_LIMIT + 1024)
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
            #[cfg(windows)]
            browser_pid,
        } if current.client.is_none() && origin == current.origin => {
            #[cfg(windows)]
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
        } if current.client == Some(client) => {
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
            #[cfg(windows)]
            browser_pid: None,
            frame: None,
            focus: None,
            focus_result: None,
            page: "http://localhost:3000/".into(),
            check: None,
        }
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
        oversized["frame"] = json!("a".repeat(FRAME_LIMIT + 2048));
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
                }
            )
            .is_err()
        );
        server.abort();
    }
}
