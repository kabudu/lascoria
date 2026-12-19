//! On-demand inspection only. A file is never proof of a model run.
pub(crate) mod job;
use crate::{architecture, attachments, db, worker::SharedDb, workspace};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use tokio::sync::Semaphore;

const FOLDERS: [&str; 2] = ["generated_images", "generated_videos"];
const MAX_BYTES: u64 = 12 * 1024 * 1024;
static READERS: Semaphore = Semaphore::const_new(2);

pub(crate) fn valid(folder: &str, name: &str) -> bool {
    if name.len() > 150
        || name.starts_with('.')
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._- ".contains(&b))
    {
        return false;
    }
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    let base = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    if base.is_empty()
        || matches!(base.as_str(), "CON" | "NUL" | "PRN" | "AUX")
        || (base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && base.as_bytes()[3].is_ascii_digit())
    {
        return false;
    }
    match folder {
        "generated_images" => matches!(
            ext.to_ascii_lowercase().as_str(),
            "png" | "jpeg" | "jpg" | "webp"
        ),
        "generated_videos" => ext.eq_ignore_ascii_case("mp4"),
        _ => false,
    }
}

fn directory(root: &Path, folder: &str) -> Result<PathBuf> {
    ensure!(FOLDERS.contains(&folder), "Unsupported media folder");
    let dir = root.join(folder);
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir() && fs::canonicalize(&dir)? == dir,
        "Choose a local output folder without links"
    );
    Ok(dir)
}

fn inventory(root: &Path) -> Result<Value> {
    let mut entries = vec![];
    let mut partial = false;
    for folder in FOLDERS {
        if !root.join(folder).try_exists()? {
            continue;
        }
        let Ok(dir) = directory(root, folder) else {
            partial = true;
            continue;
        };
        for (index, entry) in fs::read_dir(dir)?.enumerate() {
            if index >= 128 {
                partial = true;
                break;
            }
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                partial = true;
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            if !valid(folder, &name) || !entry.file_type()?.is_file() {
                partial = true;
                continue;
            }
            entries.push(format!("{folder}/{name}"));
        }
    }
    entries.sort();
    Ok(json!({"paths":entries,"partial":partial}))
}

pub(crate) fn inspect(root: &Path, p: &Value) -> Result<(Value, Vec<u8>)> {
    let path = p["path"].as_str().context("Choose an asset")?;
    let (folder, name) = path.split_once('/').context("Choose an output file")?;
    ensure!(valid(folder, name), "Unsupported media path");
    let dir = directory(root, folder)?;
    let file = workspace::open_contained(&dir, &dir.join(name))?;
    let meta = file.metadata()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(meta.nlink() == 1, "Linked files cannot be previewed");
    }
    #[cfg(windows)]
    ensure!(
        lascoria_runtime::platform::single_link(&file)?,
        "Linked files cannot be previewed"
    );
    ensure!(meta.len() <= MAX_BYTES, "Preview files up to 12 MiB");
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 == meta.len(),
        "File changed while reading. Refresh and retry."
    );
    let (mime, w, h) = if folder == FOLDERS[0] {
        let info = attachments::sniff(&bytes)?;
        let extension = name
            .rsplit('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        ensure!(
            matches!(
                (extension.as_str(), info.0),
                ("png", "image/png") | ("jpg" | "jpeg", "image/jpeg") | ("webp", "image/webp")
            ),
            "File extension does not match image format"
        );
        info
    } else {
        ensure!(
            attachments::sniff_video(&bytes)? == "video/mp4",
            "Choose an MP4"
        );
        ("video/mp4", 0, 0)
    };
    let digest = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes));
    Ok((
        json!({"path":path,"digest":digest,"bytes":meta.len(),"mime":mime,"width":w,"height":h}),
        bytes,
    ))
}

// Each folder owns its review budget. Revisions still invalidate prior decisions.
pub(crate) fn scope_key(prefix: &str, p: &Value) -> Result<String> {
    let session = p["sessionId"].as_str().context("Choose a session")?;
    let folder = p["folderId"].as_str().unwrap_or_default();
    Ok(format!(
        "{prefix}:{session}:{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(folder.as_bytes()))
    ))
}

fn resolve(db: &crate::db::Db, p: &Value) -> Result<Value> {
    let row = architecture::scope(db, p)?;
    workspace::scoped(&row, p["folderId"].as_str())
}

pub async fn handle(shared: &SharedDb, p: &Value) -> Result<Value> {
    let permit = READERS
        .try_acquire()
        .context("Finish loading the other preview first")?;
    let scoped = resolve(&shared.lock().unwrap(), p)?;
    let row = scoped.clone();
    let input = p.clone();
    let action = p["action"].as_str().context("Choose an asset action")?;
    ensure!(
        matches!(action, "list" | "preview" | "approve" | "revoke" | "use"),
        "Unknown asset action"
    );
    let (mut result, data) = tokio::task::spawn_blocking(move || -> Result<_> {
        let _permit = permit;
        workspace::check_trusted_root(&row)?;
        let root = fs::canonicalize(row["workspace"].as_str().context("Folder missing")?)?;
        if input["action"] == "list" {
            return Ok((inventory(&root)?, None));
        }
        if input["action"] == "revoke" {
            return Ok((json!({}), None));
        }
        let (info, bytes) = inspect(&root, &input)?;
        let data = (input["action"] == "preview").then(|| STANDARD.encode(bytes));
        Ok((info, data))
    })
    .await??;
    let db = shared.lock().unwrap();
    ensure!(
        resolve(&db, p)? == scoped,
        "Workspace changed. Refresh the list."
    );
    let key = scope_key("creative", p)?;
    let mut book = db
        .get("presentation", &key)?
        .unwrap_or(json!({"revision":0,"history":[]}));
    let revision = book["revision"]
        .as_u64()
        .context("Invalid review history")?;
    let folder = &p["folderId"];
    let history = book["history"]
        .as_array_mut()
        .context("Invalid review history")?;
    let current = history
        .iter()
        .rev()
        .find(|e| e["folderId"] == *folder && e["projectRevision"] == p["projectRevision"]);
    let approved = current.filter(|e| e["action"] == "approve");
    if matches!(action, "use" | "approve" | "revoke") {
        ensure!(
            p["revision"] == revision,
            "Choice changed. Refresh before continuing."
        );
        if action != "revoke" {
            ensure!(
                result["digest"] == p["digest"],
                "File changed. Review the new revision first."
            );
        }
        if action == "use" {
            ensure!(
                approved.is_some_and(|a| a["asset"] == result),
                "Approve this revision first"
            );
            return Ok(result);
        }
        if action == "revoke" && approved.is_none() {
            bail!("There is no approved revision")
        }
        let note = p["note"].as_str().unwrap_or("").trim();
        ensure!(note.len() <= 600, "Keep the review note under 600 bytes");
        history.push(json!({"folderId":folder,"projectRevision":p["projectRevision"],"asset":result,"note":note,"at":db::now_ms(),"action":action}));
        if history.len() > 64 {
            history.remove(0);
        }
        book["revision"] = json!(revision + 1);
        db.put("presentation", &key, &book)?;
    }
    result["revision"] = book["revision"].clone();
    result["history"] = Value::Array(
        book["history"]
            .as_array()
            .context("Missing history")?
            .iter()
            .rev()
            .filter(|e| e["folderId"] == *folder && e["projectRevision"] == p["projectRevision"])
            .cloned()
            .collect(),
    );
    if let Some(data) = data {
        result["data"] = Value::String(data);
    }
    Ok(result)
}
