//! A separate, explicitly confirmed subscription turn, with no checkout in its workspace.
use super::{directory, inspect, inventory, resolve};
use crate::{auth, db, worker::SharedDb, workspace};
use anyhow::{Context, Result, bail, ensure};
use lascoria_runtime as runtime;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::sync::oneshot;
use uuid::Uuid;
struct Running {
    id: String,
    cancel: Option<oneshot::Sender<()>>,
}
static ACTIVE: Mutex<Option<Running>> = Mutex::new(None);
struct Lease;
impl Drop for Lease {
    fn drop(&mut self) {
        ACTIVE.lock().unwrap().take();
    }
}
struct Scratch(PathBuf, &'static str);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn authority(store: &db::Db, p: &Value) -> Result<(Value, String)> {
    let row = resolve(store, p)?;
    let account = store
        .get("presentation", auth::POLICY)?
        .context("Sign in with your Muse subscription")?;
    ensure!(
        account["mode"] == "subscription" && account["loginPending"] != true,
        "A signed-in Muse subscription is required"
    );
    let state:Value=serde_json::from_str(&store.0.query_row::<String,_,_>(
 "SELECT json_object('generation',json_extract(value,'$.generation'),'model',json_extract(value,'$.state.modelRoute.modelId'),'profile',json_extract(value,'$.state.permissions.permissionState.profileId')) FROM sessions WHERE id=?1 AND json_extract(value,'$.state.current')=1 AND json_extract(value,'$.state.permissions.current')=1 AND json_extract(value,'$.projectContextPending') IS NULL AND json_extract(value,'$.state.activeTurnId') IS NULL",
 [p["sessionId"].as_str().context("Missing session")?],|r|r.get(0)).context("Finish the current turn and refresh permissions first")?)?;
    ensure!(
        state["generation"] == p["generation"]
            && matches!(
                state["profile"].as_str(),
                Some(":ask-me" | ":auto-review" | ":unrestricted")
            ),
        "Reconnect a writable session before generating"
    );
    let model = state["model"]
        .as_str()
        .context("Choose a Muse model first")?;
    ensure!(
        model.starts_with("muse-")
            && (6..100).contains(&model.len())
            && model
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b".-".contains(&c)),
        "Choose a Muse model first"
    );
    Ok((row, model.to_owned()))
}

fn prepare(p: &Value, row: &Value) -> Result<Scratch> {
    workspace::check_trusted_root(row)?;
    let dir = std::env::temp_dir().join(format!("lascoria-media-{}", Uuid::new_v4()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
    }
    #[cfg(windows)]
    runtime::platform::private_dir(&dir)?;
    let mut scratch = Scratch(dir, "Generate");

    let mut prompt = String::new();
    let mut continuation = false;
    ensure!(
        p["path"].is_null() && p["digest"].is_null()
            || p["path"].is_string() && p["digest"].is_string(),
        "Select the reference again"
    );
    if p["path"].is_string() {
        let root = fs::canonicalize(row["workspace"].as_str().context("Missing root")?)?;
        let (asset, bytes) = inspect(&root, p)?;
        ensure!(
            asset["digest"] == p["digest"],
            "Review the changed reference first"
        );
        ensure!(
            p["kind"] == "video" || asset["mime"] != "video/mp4",
            "Choose an image reference first"
        );
        let ext = asset["path"]
            .as_str()
            .and_then(|s| s.rsplit_once('.'))
            .context("Missing extension")?
            .1;
        let name = format!("reference.{ext}");
        runtime::platform::private_file(&scratch.0.join(&name), true)?.write_all(&bytes)?;
        continuation = asset["mime"] == "video/mp4";
        prompt = if continuation {
            format!(
                "Continue the clip using previous_video_path={name}. Match the source ratio. Do not substitute a fresh generation or a restyle. If continuation fails, stop. "
            )
        } else {
            format!("Pass {name} directly to the generation tool as the visual reference. ")
        };
        prompt.push_str("Do not inspect it with other tools. ");
    }
    let kind = p["kind"].as_str().context("Missing output")?;
    let spec = if kind == "image" {
        "muse.image_generation (Muse Image 2), PNG"
    } else {
        "muse.video_generation (Muse Video 2), 4 seconds at 720p, MP4"
    };
    let frame = p["frame"].as_str().context("Choose a shape")?;
    ensure!(
        matches!(frame, "Landscape" | "Portrait" | "Square")
            || (continuation && frame == "Match source"),
        "Unknown shape"
    );
    let frame = if continuation {
        "match the source shape"
    } else {
        frame
    };
    let brief = p["brief"].as_str().context("Describe the result")?.trim();
    ensure!(
        !brief.is_empty() && brief.chars().count() <= 1600,
        "Describe the result in at most 1600 characters"
    );
    let text = format!(
        "Use only {spec}. One generation only, {frame}. {prompt}Do not use other services, run commands or edit files. If unavailable stop. Creative brief:\n{brief}"
    );
    runtime::platform::private_file(&scratch.0.join("brief.txt"), true)?
        .write_all(text.as_bytes())?;
    if p["path"].is_string() {
        scratch.1 = if continuation {
            "Continue"
        } else if kind == "video" {
            "Animate"
        } else {
            "Edit"
        };
    }
    Ok(scratch)
}

fn publish(root: &Path, scratch: &Path, kind: &str, id: &str, call_id: &str) -> Result<String> {
    let folder = if kind == "image" {
        "generated_images"
    } else {
        "generated_videos"
    };
    let staging = fs::canonicalize(scratch)?;
    let listing = inventory(&staging)?;
    let mut paths = listing["paths"]
        .as_array()
        .context("Missing output")?
        .iter()
        .filter_map(Value::as_str)
        .filter(|path| path.starts_with(folder));
    let path = paths
        .next()
        .context("Muse returned no supported file. Check tool availability before retrying.")?;
    ensure!(
        Path::new(path).file_stem().and_then(|s| s.to_str()) == Some(call_id),
        "Output did not match the media receipt"
    );
    ensure!(paths.next().is_none(), "Unexpected additional files");
    let (asset, bytes) = inspect(&staging, &json!({"path":path}))?;
    let ext = match asset["mime"].as_str() {
        Some("video/mp4") => "mp4",
        Some("image/png") => "png",
        Some("image/jpeg") => "jpg",
        Some("image/webp") => "webp",
        _ => bail!("Unsupported media"),
    };
    if !root.join(folder).try_exists()? {
        fs::create_dir(root.join(folder))?;
    }
    let parent = directory(root, folder)?;
    let name = format!("creative-{id}.{ext}");
    let target = parent.join(&name);
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&target)?;
    ensure!(
        runtime::platform::opened_path(&file)? == target,
        "Output folder changed"
    );
    if let Err(error) = file.write_all(&bytes).and_then(|()| file.sync_all()) {
        if runtime::platform::opened_path(&file).ok().as_ref() == Some(&target) {
            let _ = fs::remove_file(&target);
        }
        return Err(error.into());
    }
    Ok(format!("{folder}/{name}"))
}

async fn generate(
    shared: &SharedDb,
    p: &Value,
    id: &str,
    mut cancel: oneshot::Receiver<()>,
    scratch: Scratch,
) -> Result<String> {
    let (row, model) = authority(&shared.lock().unwrap(), p)?;

    let kind = p["kind"].as_str().context("Missing output")?;
    let mut command = runtime::command(runtime::node());
    auth::configure(&mut command, shared).await?;
    ensure!(
        authority(&shared.lock().unwrap(), p)? == (row.clone(), model.clone()),
        "Session changed"
    );
    ensure!(cancel.try_recv().is_err(), "Generation cancelled");
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .arg(runtime::worker("creative-worker.js"))
        .arg(kind)
        .arg(&model)
        .arg(runtime::MUSE_BUILD)
        .current_dir(&scratch.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    #[cfg(unix)]
    let tree = workspace::ProcessGroup(child.id().context("Missing worker ID")?);
    #[cfg(windows)]
    let tree = runtime::process::attach_kill_on_close_job(&child)?;
    let mut pipe = child.stdin.take().context("Worker unavailable")?;
    tokio::io::AsyncWriteExt::write_all(&mut pipe, b"1")
        .await
        .context("The media worker could not start")?;
    let mut proof = child.stdout.take().context("Missing media receipt")?;
    let mut tick = tokio::time::interval(Duration::from_secs(3));
    let deadline = tokio::time::sleep(Duration::from_secs(360));
    tokio::pin!(deadline);
    let finished = loop {
        tokio::select! {
        result=child.wait()=>break Some(result?),
        _=&mut cancel=>break None,
        _=&mut deadline=>break None,
        _=tick.tick()=>if !authority(&shared.lock().unwrap(),p).is_ok_and(|(r,m)|r==row&&m==model){break None}
        }
    };
    drop(pipe);
    // End remaining descendants before opening any generated file.
    #[cfg(any(unix, windows))]
    drop(tree);
    let Some(status) = finished else {
        if tokio::time::timeout(Duration::from_secs(3), child.wait())
            .await
            .is_err()
        {
            let _ = child.kill().await;
        }
        bail!("Generation stopped. Check usage before retrying.")
    };
    ensure!(
        status.code() != Some(3),
        "Muse did not confirm a single matching media result. Check usage before retrying."
    );
    ensure!(
        status.success(),
        "Muse could not complete this request. Check your subscription and tool availability."
    );
    ensure!(
        authority(&shared.lock().unwrap(), p)? == (row.clone(), model),
        "Session changed"
    );
    use tokio::io::AsyncReadExt;
    let mut call_id = String::new();
    (&mut proof).take(129).read_to_string(&mut call_id).await?;
    ensure!(
        call_id.starts_with("call_")
            && call_id.len() <= 128
            && call_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        "Invalid media receipt"
    );
    workspace::check_trusted_root(&row)?;
    let root = fs::canonicalize(row["workspace"].as_str().context("Missing workspace")?)?;
    let id = id.to_owned();
    let kind = kind.to_owned();
    // Close the cancellation window before committing a verified result.
    {
        let mut active = ACTIVE.lock().unwrap();
        let current = active.as_mut().context("Generation stopped")?;
        ensure!(
            current.id == id && current.cancel.take().is_some(),
            "Generation stopped"
        );
    }
    tokio::task::spawn_blocking(move || publish(&root, &scratch.0, &kind, &id, &call_id)).await?
}

pub async fn handle(shared: &SharedDb, p: &Value) -> Result<Value> {
    let key = super::scope_key("creative-run", p)?;
    // Reject bad input and stale references before replacing any previous receipt.
    let prepared = if p["action"] == "generate" {
        ensure!(
            p["confirmed"] == true && matches!(p["kind"].as_str(), Some("image" | "video")),
            "Confirm one generation"
        );
        let (row, model) = authority(&shared.lock().unwrap(), p)?;
        let source = row.clone();
        let args = p.clone();
        let _permit = super::READERS
            .try_acquire()
            .context("Finish the other preview first")?;
        let scratch = tokio::task::spawn_blocking(move || {
            let _guard = _permit;
            prepare(&args, &source)
        })
        .await??;
        Some((scratch, row, model))
    } else {
        None
    };
    let store = shared.lock().unwrap();
    let row = resolve(&store, p)?;
    let mut last = store.get("presentation", &key)?.unwrap_or(json!({}));
    let mut active = ACTIVE.lock().unwrap();
    let running = active.as_ref().is_some_and(|a| last["id"] == a.id);
    let same = p["folderId"] == last["folderId"] && p["projectRevision"] == last["projectRevision"];
    match p["action"].as_str() {
        Some("status") => {
            if !same {
                return Ok(json!({}));
            }
            if running && active.as_ref().is_some_and(|a| a.cancel.is_none()) {
                last["stopping"] = json!(true);
            }
            if !running && last["state"] == "running" {
                last["state"] = json!("interrupted");
            }
            return Ok(last);
        }
        Some("cancel") => {
            ensure!(
                same && running && last["id"] == p["id"],
                "Refresh this job first"
            );
            let sender = active
                .as_mut()
                .and_then(|a| a.cancel.take())
                .context("Generation is already finishing")?;
            let _ = sender.send(());
            last["stopping"] = json!(true);
            return Ok(last);
        }
        Some("generate") => {}
        _ => bail!("Choose a media action"),
    }
    let (scratch, source, model) = prepared.context("Missing brief")?;
    ensure!(active.is_none(), "Another generation is running");
    ensure!(
        p["previous"] == last["id"] || (!same && p["previous"].is_null()),
        "Refresh before generating again"
    );
    ensure!(authority(&store, p)? == (source, model), "Session changed");
    let id = Uuid::new_v4().to_string();
    let run = json!({"id":id,"state":"running","folderId":p["folderId"],"projectRevision":p["projectRevision"],"kind":p["kind"],"startedAt":db::now_ms(),"reference":p["path"],"brief":p["brief"],"frame":p["frame"]});
    ensure!(run.to_string().len() < 10000, "Shorten the brief");
    store.put("presentation", &key, &run)?;
    let mut observation = json!({"turn":id,"cursor":id,"activity":p["kind"],"observed":run["startedAt"],"prompt":0,"output":0,"total":0,"status":"inProgress","label":scratch.1,"revision":1});
    let session = p["sessionId"].as_str().unwrap_or_default().to_owned();
    let generation = p["generation"].as_u64().unwrap_or_default();
    crate::insights::record(&store, &session, generation, &observation);
    let (sender, receiver) = oneshot::channel();
    *active = Some(Running {
        id: id.clone(),
        cancel: Some(sender),
    });
    let db = shared.clone();
    let args = p.clone();
    let mut receipt = run.clone();
    drop(active);
    drop(store);
    drop(row);
    tokio::spawn(async move {
        let _lease = Lease;
        match generate(&db, &args, &id, receiver, scratch).await {
            Ok(path) => {
                receipt["state"] = json!("complete");
                receipt["path"] = json!(path);
            }
            Err(e) => {
                receipt["state"] = json!("stopped");
                receipt["error"] = json!(e.to_string().chars().take(180).collect::<String>());
            }
        }
        receipt["finishedAt"] = json!(db::now_ms());
        let store = db.lock().unwrap();
        if store
            .get("presentation", &key)
            .ok()
            .flatten()
            .is_some_and(|v| v["id"] == id)
        {
            observation["revision"] = json!(2);
            observation["status"] = json!(if receipt["state"] == "complete" {
                "completed"
            } else {
                "failed"
            });
            observation["duration"] = json!(
                db::now_ms()
                    .saturating_sub(observation["observed"].as_u64().unwrap_or_default() as u128)
            );
            crate::insights::record(&store, &session, generation, &observation);
            let _ = store.put("presentation", &key, &receipt);
        }
    });
    Ok(run)
}

#[test]
fn continuation_uses_only_the_reviewed_clip() -> Result<()> {
    let dir = std::env::temp_dir().join(format!("lascoria-clip-{}", Uuid::new_v4()));
    fs::create_dir(&dir)?;
    let root = Scratch(dunce::canonicalize(dir)?, "Generate");
    let row = json!({"workspace":root.0});
    let path = "generated_videos/boat.mp4";
    fs::create_dir(root.0.join("generated_videos"))?;
    let bytes = b"\0\0\0\x10ftypisom0000";
    fs::write(root.0.join(path), bytes)?;
    let mut request = json!({"kind":"video","brief":"Follow the boat","frame":"Match source"});
    assert!(prepare(&request, &row).is_err());
    request["path"] = json!(path);
    request["digest"] = inspect(&fs::canonicalize(&root.0)?, &request)?.0["digest"].clone();
    let staging = prepare(&request, &row)?;
    assert_eq!(fs::read(staging.0.join("reference.mp4"))?, bytes);
    let prompt = fs::read_to_string(staging.0.join("brief.txt"))?;
    assert!(prompt.contains("previous_video_path=reference.mp4"));
    assert!(prompt.contains("match the source shape"));
    request["kind"] = json!("image");
    assert!(prepare(&request, &row).is_err());
    request["kind"] = json!("video");
    fs::write(root.0.join(path), b"\0\0\0\x10ftypisom0001")?;
    assert!(prepare(&request, &row).is_err());
    Ok(())
}
