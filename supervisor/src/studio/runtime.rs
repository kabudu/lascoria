//! Ephemeral, desktop-only PTYs. Commands and output never enter the journal.
use super::{files, scope, writable};
use crate::{worker::SharedDb, workspace};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use uuid::Uuid;

const KEEP: usize = 128 * 1024;
const TIMEOUT: Duration = Duration::from_secs(90);
// A shutdown must also wait for terminals already removed by idle cleanup.
static DRAIN: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());
static PROCESSES: Mutex<Vec<Runtime>> = Mutex::new(Vec::new());
#[derive(Default)]
struct Tail {
    end: u64,
    bytes: VecDeque<u8>,
}
impl Tail {
    fn append(&mut self, b: &[u8]) {
        self.end += b.len() as u64;
        self.bytes.extend(b);
        self.bytes.drain(..self.bytes.len().saturating_sub(KEEP));
    }
    fn read(&self, cursor: u64) -> Value {
        let start = self.end - self.bytes.len() as u64;
        let mut offset = cursor.clamp(start, self.end);
        if cursor < start {
            while self
                .bytes
                .get((offset - start) as usize)
                .is_some_and(|b| b & 0xc0 == 0x80)
            {
                offset += 1;
            }
        }
        let data: Vec<u8> = self
            .bytes
            .iter()
            .skip((offset - start) as usize)
            .take(32 * 1024)
            .copied()
            .collect();
        json!({"data":STANDARD.encode(&data),"cursor":offset+data.len() as u64,"lost":cursor<start,"retained":self.bytes.len()})
    }
}
struct Runtime {
    id: Uuid,
    owner: Value,
    pid: Option<u32>,
    child: Option<Box<dyn Child + Send + Sync>>,
    master: Box<dyn MasterPty + Send>,
    tx: mpsc::SyncSender<Vec<u8>>,
    output: Arc<Mutex<Tail>>,
    touched: Instant,
    exit: Option<u32>,
    script: Option<String>,
    debug: bool,
    trace: bool,
    _reference: tokio::sync::RwLockReadGuard<'static, ()>,
}
impl Drop for Runtime {
    fn drop(&mut self) {
        if self.exit.is_none()
            && let Some(child) = &mut self.child
        {
            #[cfg(unix)]
            if let Some(pid) = self.pid.filter(|p| *p > 1) {
                // portable-pty creates a fresh session. Only signal groups still
                // attached to this owned session, never a pid from the renderer.
                let pid = pid as libc::pid_t;
                super::processes::terminate_session(pid);
                for group in [self.master.process_group_leader(), Some(pid)]
                    .into_iter()
                    .flatten()
                {
                    // SAFETY: numeric process identifiers, no borrowed pointers.
                    unsafe {
                        if group > 1 && libc::getsid(group) == pid {
                            libc::kill(-group, libc::SIGKILL);
                        }
                    }
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
fn pool() -> Result<std::sync::MutexGuard<'static, Vec<Runtime>>> {
    PROCESSES
        .lock()
        .map_err(|_| anyhow::anyhow!("Terminal service unavailable"))
}
pub async fn stop_all() {
    let _drain = DRAIN.write().await;
    let _ = tokio::task::spawn_blocking(|| {
        if let Ok(mut held) = pool() {
            let old = std::mem::take(&mut *held);
            drop(held);
            drop(old);
        }
    })
    .await;
}
pub async fn stop_session(id: &str) {
    let _drain = DRAIN.write().await;
    let id = id.to_owned();
    let _ = tokio::task::spawn_blocking(move || {
        if let Ok(mut held) = pool() {
            let mut old = vec![];
            while let Some(i) = held.iter().position(|x| x.owner["sessionId"] == id) {
                old.push(held.swap_remove(i));
            }
            drop(held);
            drop(old);
        }
    })
    .await;
}
fn owner(p: &Value) -> Result<Value> {
    let task = p["task"]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() < 2048)
        .context("Select a task")?;
    Ok(
        json!({"sessionId":p["sessionId"],"generation":p["generation"],"folderId":p["folderId"],"projectRevision":p["projectRevision"],"task":task}),
    )
}
fn size(p: &Value) -> PtySize {
    PtySize {
        rows: p["rows"].as_u64().unwrap_or(24).clamp(4, 120) as u16,
        cols: p["cols"].as_u64().unwrap_or(90).clamp(16, 300) as u16,
        pixel_width: 0,
        pixel_height: 0,
    }
}
fn safe_script(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_:.".contains(&c))
}
async fn scripts(folder: &Path) -> Result<Value> {
    if !folder.join("package.json").try_exists()? {
        return Ok(json!({"scripts":[]}));
    }
    files::visible(folder, "package.json").await?;
    let package = files::read(folder, "package.json")?;
    let manifest: Value =
        serde_json::from_str(&package.text).context("Cannot read package.json")?;
    let mut scripts = vec![];
    if let Some(entries) = manifest["scripts"].as_object() {
        for (name, value) in entries.iter().filter(|(n, _)| safe_script(n)).take(64) {
            if let Some(command) = value
                .as_str()
                .filter(|s| s.len() <= 2048 && !s.chars().any(char::is_control))
            {
                scripts.push(json!({"name":name,"command":command}));
            }
        }
    }
    Ok(json!({"scripts":scripts,"revision":package.revision}))
}

const DEBUGGER: &str = include_str!("../../../src/studio-debug.cjs");
fn test_path(path: &str) -> bool {
    [".js", ".mjs", ".cjs"].iter().any(|ext| {
        path.strip_suffix(ext).is_some_and(|base| {
            base.ends_with(".test")
                || base.ends_with(".spec")
                || base == "test"
                || base.starts_with("test/")
                || base.contains("/test/")
                || base.split('/').any(|s| matches!(s, "tests" | "__tests__"))
        })
    })
}
async fn discover(folder: &Path) -> Result<Value> {
    let listing = workspace::git(
        folder,
        &[
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            "*.js",
            "*.cjs",
            "*.mjs",
            "*.db",
            "*.sqlite",
            "*.sqlite3",
        ],
    )
    .await?;
    let mut tests = vec![];
    let mut databases = vec![];
    for path in listing
        .split_terminator('\0')
        .filter(|s| files::validate(s).is_ok())
    {
        if test_path(path) && tests.len() < 128 {
            tests.push(path)
        }
        if [".sqlite", ".sqlite3", ".db"]
            .iter()
            .any(|ext| path.ends_with(ext))
            && databases.len() < 64
        {
            databases.push(path)
        }
    }
    Ok(json!({"tests":tests,"databases":databases}))
}
fn environment(p: &Value) -> Result<Option<&str>> {
    if p["environment"].is_null() {
        return Ok(None);
    }
    let mode = p["environment"].as_str().context("Choose an environment")?;
    ensure!(
        matches!(mode, "test" | "development" | "production"),
        "Choose a supported environment"
    );
    Ok(Some(mode))
}
async fn node_entry(folder: &Path, p: &Value) -> Result<()> {
    let path = p["entry"].as_str().context("Choose a JavaScript file")?;
    files::visible(folder, path).await?;
    let source = files::read(folder, path)?;
    ensure!(
        p["revision"] == source.revision,
        "File changed. Reopen the runtime tools to review it."
    );
    if p["mode"] == "debug" || p["mode"] == "trace" {
        ensure!(
            [".js", ".cjs", ".mjs"]
                .iter()
                .any(|ext| path.ends_with(ext))
                && p["revision"] == source.revision,
            "Reopen the saved JavaScript file"
        );
        if p["mode"] == "trace" {
            return Ok(());
        }
        ensure!(
            p["line"]
                .as_u64()
                .is_some_and(|n| n > 0 && n <= source.text.lines().count() as u64),
            "Choose an existing breakpoint line"
        );
    } else {
        ensure!(
            test_path(path) && !path.contains(['*', '?', '[', ']', '{', '}']),
            "Choose a Node test file"
        );
    }
    Ok(())
}
fn command(folder: &Path, script: Option<&str>, p: &Value) -> Result<CommandBuilder> {
    #[cfg(windows)]
    let mut cmd = {
        let mut cmd = CommandBuilder::new(std::env::current_exe()?);
        cmd.arg("--studio-job");
        cmd.arg(script.unwrap_or(""));
        cmd
    };
    #[cfg(unix)]
    let mut cmd = {
        let mut cmd = CommandBuilder::new("/bin/sh");
        if let Some(s) = script {
            cmd.args(["-c", "exec npm --ignore-scripts run -- \"$1\"", "studio", s]);
        } else {
            cmd.arg("-i");
        }
        cmd
    };
    if matches!(p["mode"].as_str(), Some("debug" | "test" | "trace")) {
        let entry = files::joined(
            dunce::simplified(folder),
            p["entry"].as_str().context("Choose a source file")?,
        );
        #[cfg(unix)]
        {
            cmd = CommandBuilder::new(lascoria_runtime::node());
        }
        #[cfg(windows)]
        {
            cmd = CommandBuilder::new(std::env::current_exe()?);
            cmd.args(["--studio-job", "--node"]);
            cmd.arg(lascoria_runtime::node());
        }
        if p["mode"] == "trace" {
            cmd.args(["-e", include_str!("../../../src/studio-trace.cjs"), "--"]);
            cmd.arg(entry);
        } else if p["mode"] == "debug" {
            cmd.args(["-e", DEBUGGER, "--"]);
            cmd.arg(entry);
            cmd.arg(p["line"].to_string());
        } else {
            cmd.args([
                "--test",
                "--experimental-test-coverage",
                "--test-reporter=spec",
                "--",
            ]);
            cmd.arg(entry);
        }
    }
    cmd.cwd(folder);
    cmd.env_clear();
    for name in [
        "HOME",
        "USER",
        "LANG",
        "LC_CTYPE",
        "TEMP",
        "TMP",
        "TMPDIR",
        "USERPROFILE",
        "SystemRoot",
        "LOCALAPPDATA",
        "APPDATA",
        "PATHEXT",
        "COMSPEC",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value)
        }
    }
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let clean: Vec<_> = std::env::split_paths(&paths)
        .filter(|entry| {
            entry.is_absolute() && !super::canonical(entry).starts_with(super::canonical(folder))
        })
        .collect();
    cmd.env("PATH", std::env::join_paths(clean)?);
    if let Some(mode) = environment(p)? {
        cmd.env("NODE_ENV", mode);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("HISTFILE", if cfg!(windows) { "NUL" } else { "/dev/null" });
    Ok(cmd)
}
// portable-pty requests cursor inheritance on Windows. A new terminal starts
// at row 1, column 1 even when no renderer is attached (e.g. a project script).
// Consume only the initial query so an attached terminal cannot reply twice.
#[cfg(any(windows, test))]
fn startup_prefix(reader: &mut impl Read) -> Vec<u8> {
    let mut prefix = Vec::with_capacity(4);
    for expected in b"\x1b[6n" {
        let mut byte = [0];
        if reader.read_exact(&mut byte).is_err() {
            break;
        }
        prefix.push(byte[0]);
        if byte[0] != *expected {
            break;
        }
    }
    prefix
}
fn start(p: &Value, folder: &Path, owner: Value, script: Option<String>) -> Result<Value> {
    let reference = crate::storage_cleanup::workspace_reference()?;
    let held = pool()?;
    ensure!(
        held.len() < 6
            && !held
                .iter()
                .any(|x| x.owner == owner && x.script.is_some() == script.is_some()),
        "Close the previous terminal or server first"
    );
    drop(held);
    // ConPTY inserts line breaks at the console width. Trace records are
    // bounded to 512 ASCII bytes. Debug source links also need unbroken lines.
    let trace = p["mode"] == "trace";
    let mut dimensions = size(p);
    if trace || (cfg!(windows) && p["mode"] == "debug") {
        dimensions.cols = 513;
    }
    let pair = native_pty_system().openpty(dimensions)?;
    let mut input = pair.master.take_writer()?;
    let mut read = pair.master.try_clone_reader()?;
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(16);
    let output = Arc::new(Mutex::new(Tail::default()));
    let sink = output.clone();
    let id = Uuid::new_v4();
    let child = pair
        .slave
        .spawn_command(command(folder, script.as_deref(), p)?)?;
    drop(pair.slave);
    let runtime = Runtime {
        id,
        debug: p["mode"] == "debug",
        trace,
        owner,
        pid: child.process_id(),
        child: Some(child),
        master: pair.master,
        tx,
        output,
        touched: Instant::now(),
        exit: None,
        script,
        _reference: reference,
    };
    #[cfg(windows)]
    let (ready, startup) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("studio-output".into())
        .spawn(move || {
            #[cfg(windows)]
            {
                let prefix = startup_prefix(&mut read);
                let query = prefix == b"\x1b[6n";
                if (!query || ready.send(true).is_err())
                    && let Ok(mut data) = sink.lock()
                {
                    data.append(&prefix);
                }
                drop(ready);
            }
            let mut buf = [0; 8192];
            while let Ok(n) = read.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let Ok(mut data) = sink.lock() else { break };
                data.append(&buf[..n]);
            }
        })?;
    std::thread::Builder::new()
        .name("studio-input".into())
        .spawn(move || {
            #[cfg(windows)]
            if startup.recv_timeout(Duration::from_secs(2)) == Ok(true)
                && input
                    .write_all(b"\x1b[1;1R")
                    .and_then(|_| input.flush())
                    .is_err()
            {
                return;
            }
            while let Ok(bytes) = rx.recv() {
                if input.write_all(&bytes).and_then(|_| input.flush()).is_err() {
                    break;
                }
            }
        })?;
    pool()?.push(runtime);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let cleanup = DRAIN.read().await;
            let Ok(mut held) = pool() else { return };
            let Some(i) = held.iter().position(|x| x.id == id) else {
                return;
            };
            if held[i].touched.elapsed() > TIMEOUT {
                let old = held.swap_remove(i);
                drop(held);
                tokio::task::spawn_blocking(move || {
                    drop(old);
                    drop(cleanup);
                });
                return;
            }
        }
    });
    Ok(json!({"handle":id.to_string()}))
}

pub async fn handle(db: &SharedDb, p: &Value) -> Result<Value> {
    let _active = DRAIN.read().await;
    let owner = owner(p)?;
    let action = p["action"].as_str().context("Choose a terminal action")?;
    let matches = |x: &Runtime| x.owner == owner && p["handle"] == x.id.to_string();
    if action == "stop" {
        let stopped = {
            let mut held = pool()?;
            let i = held
                .iter()
                .position(|x| {
                    x.owner["sessionId"] == p["sessionId"] && p["handle"] == x.id.to_string()
                })
                .context("This terminal has closed")?;
            held.swap_remove(i)
        };
        tokio::task::spawn_blocking(move || drop(stopped)).await?;
        return Ok(json!({}));
    }
    let row = scope(db, p)?;
    workspace::check_trusted_root(&row)?;
    let folder = Path::new(row["workspace"].as_str().context("Missing workspace")?);
    if action == "database" {
        drop(_active);
        let result = super::database::browse(folder, p).await?;
        ensure!(scope(db, p)? == row, "Folder changed. Reopen Studio");
        return Ok(result);
    }
    if action == "resources" {
        let pid = pool()?
            .iter()
            .find(|x| matches(x) && x.exit.is_none())
            .and_then(|x| x.pid)
            .context("Process stopped")?;
        let stats = tokio::task::spawn_blocking(move || super::processes::resources(pid)).await??;
        ensure!(
            pool()?.iter().any(|x| matches(x) && x.exit.is_none()),
            "Process changed"
        );
        return Ok(stats);
    }
    if action == "testRevision" {
        let entry = p["entry"]
            .as_str()
            .filter(|s| test_path(s))
            .context("Choose a test")?;
        files::visible(folder, entry).await?;
        return Ok(json!({"revision":files::read(folder,entry)?.revision}));
    }
    if action == "discover" {
        return discover(folder).await;
    }
    if action == "scripts" {
        return scripts(folder).await;
    }
    if action == "start" {
        ensure!(
            p["mode"].is_null() || matches!(p["mode"].as_str(), Some("debug" | "test" | "trace")),
            "Choose a runtime action"
        );
        ensure!(p["confirmed"] == true, "Confirm running local code first");
        ensure!(
            p["script"].is_null() || p["script"].is_string(),
            "Choose a script"
        );
        let permit = super::ADMISSION.lock().await;
        writable(db, &row, p)?;
        super::check_others(db, &super::canonical(folder))?;
        let script = if matches!(p["mode"].as_str(), Some("debug" | "test" | "trace")) {
            node_entry(folder, p).await?;
            Some(format!("@{}", p["mode"].as_str().unwrap_or_default()))
        } else if let Some(name) = p["script"].as_str() {
            let list = scripts(folder).await?;
            ensure!(
                list["revision"] == p["revision"]
                    && list["scripts"]
                        .as_array()
                        .is_some_and(|v| v.iter().any(|s| s["name"] == name)),
                "Review the updated package scripts"
            );
            Some(name.to_owned())
        } else {
            None
        };
        let p = p.clone();
        let folder = folder.to_path_buf();
        let result = tokio::task::spawn_blocking(move || start(&p, &folder, owner, script)).await?;
        drop(permit);
        return result;
    }
    if action == "input" {
        writable(db, &row, p)?;
    }
    // Do not reap the session leader until its remaining jobs have been stopped.
    // Ownership of the unreaped child pins its PID throughout the blocking cleanup.
    #[cfg(unix)]
    if action == "read" {
        let exited = {
            let mut held = pool()?;
            let run = held
                .iter_mut()
                .find(|x| matches(x))
                .context("This terminal has closed")?;
            if let Some(pid) = run.pid.filter(|p| *p > 1)
                && run.child.is_some()
                && super::processes::exited(pid)?
            {
                run.child.take().map(|child| (pid, child))
            } else {
                None
            }
        };
        if let Some((pid, mut child)) = exited {
            let status = tokio::task::spawn_blocking(move || {
                super::processes::terminate_session(pid as libc::pid_t);
                child.wait().map(|s| s.exit_code())
            })
            .await;
            let mut held = pool()?;
            if let Some(i) = held.iter().position(&matches) {
                match status {
                    Ok(Ok(code)) => held[i].exit = Some(code),
                    _ => {
                        held.swap_remove(i);
                        bail!("This terminal has closed");
                    }
                }
            }
        }
    }
    let mut held = pool()?;
    let run = held
        .iter_mut()
        .find(|r| matches(r))
        .context("This terminal has closed")?;
    #[cfg(windows)]
    if run.exit.is_none()
        && let Some(child) = &mut run.child
    {
        run.exit = child.try_wait()?.map(|s| s.exit_code())
    }
    run.touched = Instant::now();
    match action {
        "read" => {
            let mut v = run
                .output
                .lock()
                .map_err(|_| anyhow::anyhow!("Terminal unavailable"))?
                .read(p["cursor"].as_u64().unwrap_or(0));
            v["pid"] = json!(run.pid);
            v["exit"] = json!(run.exit);
            Ok(v)
        }
        "resize" => {
            if !(run.trace || (cfg!(windows) && run.debug)) {
                run.master.resize(size(p))?;
            }
            Ok(json!({}))
        }
        "input" => {
            let bytes = p["input"]
                .as_str()
                .filter(|s| s.len() <= 8192)
                .context("Paste up to 8 KiB at once")?;
            ensure!(
                run.exit.is_none()
                    && (run.script.is_none()
                        || bytes == "\x03"
                        || (run.debug
                            && matches!(bytes, "next\r" | "resume\r" | "into\r" | "out\r"))),
                "Open an interactive shell to type"
            );
            run.tx
                .try_send(bytes.as_bytes().to_vec())
                .map_err(|_| anyhow::anyhow!("Terminal busy. Try again"))?;
            Ok(json!({}))
        }
        _ => bail!("Unknown terminal operation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_handshake_only_consumes_the_opening_query() {
        let mut stream = &b"\x1b[6nhello\x1b[6n"[..];
        assert_eq!(startup_prefix(&mut stream), b"\x1b[6n");
        assert_eq!(stream, b"hello\x1b[6n");
        for bytes in [b"\x1b[2Jhello".as_slice(), b"\x1b[", b"plain"] {
            let mut rest = bytes;
            let mut preserved = startup_prefix(&mut rest);
            preserved.extend_from_slice(rest);
            assert_eq!(preserved, bytes);
        }
    }
    #[test]
    fn tail_wrap_and_script_names() {
        let mut tail = Tail::default();
        tail.append(&vec![42; KEEP + 27]);
        assert_eq!(tail.bytes.len(), KEEP);
        assert_eq!(tail.read(0)["lost"], true);
        assert_eq!(tail.read(27)["lost"], false);
        assert!(safe_script("dev:app"));
        for bad in ["--config", "x;y", "../x", "x | sh", "x%PATH%", "a b"] {
            assert!(!safe_script(bad))
        }
    }
}
