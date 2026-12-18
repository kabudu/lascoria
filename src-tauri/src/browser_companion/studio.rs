//! A single private, loopback-only rendering process. No remote DOM in Tauri.
use super::{PreviewResources, browser_preview_enabled, spawn_preview};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout},
    sync::Mutex,
    time::timeout,
};
use uuid::Uuid;

struct Render {
    handle: Uuid,
    task: String,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    child: Child,
    resources: PreviewResources,
    touched: Instant,
}
static RENDER: Mutex<Option<Render>> = Mutex::const_new(None);
impl Render {
    async fn end(mut self) {
        drop(self.input);
        let reaped = matches!(
            timeout(Duration::from_secs(3), self.child.wait()).await,
            Ok(Ok(_))
        );
        self.resources.finish_worker(&mut self.child, reaped).await;
    }
    async fn frame(&mut self, params: Value) -> Result<Value, String> {
        self.input
            .write_all(format!("{params}\n").as_bytes())
            .await
            .map_err(|_| "Preview disconnected")?;
        let mut line = Vec::new();
        (&mut self.output)
            .take(500001)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| "Preview unavailable")?;
        if line.len() > 500000 {
            return Err("This preview is too large".into());
        }
        let mut reply: Value = serde_json::from_slice(&line).map_err(|_| "Reopen this preview")?;
        if !browser_preview_enabled()
            || reply["image"]
                .as_str()
                .is_none_or(|s| !s.starts_with("/9j/"))
        {
            return Err(
                "Could not render the page. Check the local server and preview permission.".into(),
            );
        }
        self.touched = Instant::now();
        reply["handle"] = json!(self.handle.to_string());
        Ok(reply)
    }
}
#[derive(serde::Deserialize)]
pub(crate) struct FrameRequest {
    task: String,
    handle: Option<String>,
    url: Option<String>,
    width: u16,
    height: u16,
    point: Option<[u16; 2]>,
    expected: Option<String>,
    reload: bool,
    stop: bool,
}

// Signal in-flight renders before waiting for the renderer lock.
static CANCEL: std::sync::LazyLock<tokio::sync::broadcast::Sender<(String, String)>> =
    std::sync::LazyLock::new(|| tokio::sync::broadcast::channel(8).0);

#[tauri::command]
pub(crate) async fn studio_frame(
    app: tauri::AppHandle,
    request: FrameRequest,
) -> Result<Value, String> {
    let FrameRequest {
        task,
        handle,
        url,
        width,
        height,
        point,
        expected,
        reload,
        stop,
    } = request;
    if task.is_empty()
        || task.len() > 4096
        || expected.as_ref().is_some_and(|s| s.len() > 800)
        || !matches!((width, height), (1280, 800) | (768, 1024) | (390, 844))
    {
        return Err("Select a task and preview size".into());
    }
    if stop && let Some(id) = &handle {
        let _ = CANCEL.send((task.clone(), id.clone()));
    }
    let mut active = RENDER.lock().await;
    let mut cancelled = CANCEL.subscribe();
    let frame = json!({"width":width,"height":height,"x":point.map(|p|p[0]),"y":point.map(|p|p[1]),"reload":reload,"expected":expected});
    let message = if let Some(id) = handle {
        if !active
            .as_ref()
            .is_some_and(|r| r.task == task && r.handle.to_string() == id)
        {
            return Err("Preview ended".into());
        }
        if stop || !browser_preview_enabled() {
            if let Some(r) = active.take() {
                r.end().await
            }
            return Ok(Value::Null);
        }
        frame
    } else {
        if stop || !browser_preview_enabled() {
            return Err("Enable browser previews in Settings first".into());
        }
        let page = crate::browser_preview_url(&url.ok_or("Choose a local URL")?)?;
        if let Some(r) = active.take() {
            r.end().await
        }
        let (mut child, resources) = spawn_preview(&app)?;
        let handle = Uuid::new_v4();
        *active = Some(Render {
            handle,
            task,
            input: child.stdin.take().ok_or("Missing preview input")?,
            output: BufReader::new(child.stdout.take().ok_or("Missing preview output")?),
            child,
            resources,
            touched: Instant::now(),
        });
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let mut active = RENDER.lock().await;
                let Some(r) = active.as_ref().filter(|r| r.handle == handle) else {
                    return;
                };
                if !browser_preview_enabled() || r.touched.elapsed() > Duration::from_secs(20) {
                    if let Some(r) = active.take() {
                        r.end().await
                    }
                    return;
                }
            }
        });
        json!({"page":page.as_str(),"studio":frame})
    };
    let result = {
        let render = active.as_mut().ok_or("Preview unavailable")?;
        let key = (render.task.clone(), render.handle.to_string());
        let request = timeout(Duration::from_secs(24), render.frame(message));
        tokio::pin!(request);
        loop {
            tokio::select! {
                response=&mut request=>break response.unwrap_or_else(|_| Err("Preview timed out".into())),
                event=cancelled.recv()=>if event.is_ok_and(|id|id==key) {break Err("Preview closed".into())},
                ()=tokio::time::sleep(Duration::from_millis(150))=>if !browser_preview_enabled(){break Err("Preview disabled".into())}
            }
        }
    };
    if result.is_err()
        && let Some(r) = active.take()
    {
        r.end().await
    }
    result
}
