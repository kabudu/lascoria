//! Desktop-only task editing. Session lanes serialize turns and saves; the short
//! lease also covers other Lascoria sessions using the same working folder.
pub mod assets;
mod database;
pub(crate) mod files;
mod processes;
pub mod runtime;
use crate::{architecture, mission, worker::SharedDb, workspace};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

struct Lease {
    session: String,
    file: PathBuf,
    generation: i64,
    revision: Value,
    folder: Value,
    id: Uuid,
    expires: Instant,
    transfer: Option<(Uuid, String, String)>,
}
static LEASES: Mutex<Vec<Lease>> = Mutex::new(Vec::new());
const LEASE_TIME: Duration = Duration::from_secs(120);
fn leases() -> Result<std::sync::MutexGuard<'static, Vec<Lease>>> {
    let mut held = LEASES
        .lock()
        .map_err(|_| anyhow::anyhow!("Editing unavailable"))?;
    held.retain(|l| l.expires > Instant::now());
    Ok(held)
}
pub fn release_session(id: &str) -> Result<()> {
    leases()?.retain(|lease| lease.session != id);
    Ok(())
}
fn canonical(path: &std::path::Path) -> PathBuf {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_owned());
    if cfg!(any(windows, target_os = "macos")) {
        return PathBuf::from(resolved.to_string_lossy().to_lowercase());
    }
    resolved
}
fn overlaps(row: &Value, file: &std::path::Path) -> bool {
    let contains = |p: &Value| {
        p.as_str()
            .is_some_and(|s| file.starts_with(canonical(s.as_ref())))
    };
    contains(&row["workspace"])
        || contains(&row["managedWorkspace"]["path"])
        || [&row["managedWorkspaces"], &row["projectContext"]["folders"]]
            .iter()
            .filter_map(|a| a.as_array())
            .flatten()
            .any(|f| contains(&f["path"]))
}
// Admission covers the gap between checking overlaps and recording the work in SQLite.
pub static ADMISSION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub fn check_turn(row: &Value) -> Result<()> {
    for l in leases()?.iter() {
        ensure!(
            row["id"] != l.session && !overlaps(row, &l.file),
            "Finish editing in Living Studio before changing this folder"
        );
    }
    Ok(())
}
// Reserve only the affected folder during Git operations. Do not hold the
// global admission lock across a hook, merge, or worktree removal. The
// supervisor's work permits bound the number of simultaneous reservations.
static CHANGES: Mutex<Vec<(Uuid, PathBuf)>> = Mutex::new(Vec::new());
pub struct Change(Uuid);
impl Drop for Change {
    fn drop(&mut self) {
        if let Ok(mut active) = CHANGES.lock() {
            active.retain(|(id, _)| *id != self.0);
        }
    }
}
pub fn reserve_change(row: &Value) -> Result<Change> {
    let mut roots = vec![canonical(
        row["workspace"]
            .as_str()
            .context("Select a folder")?
            .as_ref(),
    )];
    for folder in std::iter::once(&row["managedWorkspace"]).chain(
        [&row["managedWorkspaces"], &row["projectContext"]["folders"]]
            .into_iter()
            .filter_map(Value::as_array)
            .flatten(),
    ) {
        if let Some(path) = folder["path"].as_str() {
            roots.push(canonical(path.as_ref()));
        }
    }
    let id = Uuid::new_v4();
    CHANGES
        .lock()
        .map_err(|_| anyhow::anyhow!("Workspace unavailable"))?
        .extend(roots.into_iter().map(|root| (id, root)));
    Ok(Change(id))
}
pub(crate) fn check_delivery(db: &SharedDb, root: &std::path::Path) -> Result<()> {
    check_others(db, &canonical(root))
}
fn check_others(db: &SharedDb, file: &std::path::Path) -> Result<()> {
    ensure!(
        !CHANGES
            .lock()
            .map_err(|_| anyhow::anyhow!("Workspace unavailable"))?
            .iter()
            .any(|(_, root)| file.starts_with(root) || root.starts_with(file)),
        "Another session is changing this folder. Wait for it to finish"
    );
    let rows = {
        let guard = db
            .lock()
            .map_err(|_| anyhow::anyhow!("Session data unavailable"))?;
        let mut query=guard.0.prepare("SELECT json_object('workspace',json_extract(value,'$.workspace'),
       'managedWorkspaces',json_extract(value,'$.managedWorkspaces'),'managedWorkspace',json_extract(value,'$.managedWorkspace'),
       'projectContext',json_extract(value,'$.projectContext')) FROM sessions WHERE
       (json_extract(value,'$.state.current')=1 AND (
         json_extract(value,'$.state.activeTurnId') IS NOT NULL
         OR json_array_length(value,'$.state.living.queue')>0
         OR EXISTS (SELECT 1 FROM json_each(sessions.value,'$.state.items') AS item
           WHERE json_extract(item.value,'$.status')='inProgress' AND (
             (json_extract(item.value,'$.kind')='toolCall' AND json_extract(item.value,'$.background')=1)
             OR (json_extract(item.value,'$.kind')='workflow' AND json_extract(item.value,'$.paused') IS NOT 1)
             OR json_extract(item.value,'$.kind')='subagent'))))
       OR id IN (SELECT json_extract(value,'$.sessionId') FROM commands
        WHERE (json_extract(value,'$.operation')='workspace/run' AND json_extract(value,'$.status')='running')
        OR (json_extract(value,'$.operation')='agentControl' AND
          (json_extract(value,'$.status')='sending' OR
          (json_extract(value,'$.status')='accepted' AND json_extract(value,'$.result.turnId') IS NOT NULL
          AND json_extract(value,'$.params.action') IN ('turn/start','workflow/resume'))))
        OR (json_extract(value,'$.operation')='turn' AND json_extract(value,'$.status') IN ('sending','accepted')))")?;
        query
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    for row in rows {
        ensure!(
            !overlaps(&serde_json::from_str(&row)?, file),
            "Another session is working here. Wait for it to finish"
        );
    }
    Ok(())
}

fn scope(db: &SharedDb, p: &Value) -> Result<Value> {
    let row = architecture::scope(
        &*db.lock()
            .map_err(|_| anyhow::anyhow!("Session data unavailable"))?,
        p,
    )?;
    workspace::scoped(&row, p["folderId"].as_str())
}
fn writable(db: &SharedDb, row: &Value, p: &Value) -> Result<()> {
    ensure!(
        !mission::integration_session(db, row)?,
        "Integration worktrees are for review"
    );
    ensure!(scope(db, p)? == *row, "Folder changed. Reopen Studio");
    let guard = db
        .lock()
        .map_err(|_| anyhow::anyhow!("Session data unavailable"))?;
    let id = row["id"].as_str().context("Select a session")?;
    let ready:bool=guard.0.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1
        AND json_extract(value,'$.generation')=?2 AND json_extract(value,'$.state.current')=1
        AND json_extract(value,'$.state.permissions.current')=1
        AND json_extract(value,'$.state.permissions.permissionState.profileId') IN (':ask-me',':auto-review',':unrestricted')
        AND json_extract(value,'$.projectContextPending') IS NULL
        AND json_extract(value,'$.state.activeTurnId') IS NULL)",rusqlite::params![id,p["generation"].as_i64().context("Refresh session")?],|r|r.get(0))?;
    ensure!(
        ready && !guard.test_running(id)?,
        "Finish active work and reconnect a writable session first"
    );
    Ok(())
}

pub async fn handle(db: &SharedDb, p: &Value) -> Result<Value> {
    let id = p["sessionId"].as_str().context("Choose a session")?;
    let action = p["action"].as_str().context("Choose an action")?;
    if action == "release" {
        leases()?.retain(|l| l.session != id || p["lease"] != l.id.to_string());
        return Ok(json!({}));
    }
    let _guard = crate::storage_cleanup::workspace_reference()?;
    let row = scope(db, p)?;
    workspace::check_trusted_root(&row)?;
    let folder = PathBuf::from(row["workspace"].as_str().context("Missing folder")?);
    let path = p["path"].as_str().context("Select a file")?.to_owned();
    files::validate(&path)?;
    let file = canonical(&files::joined(&folder, &path));
    let matches = |l: &Lease| {
        l.session == id
            && l.file == file
            && p["lease"] == l.id.to_string()
            && p["generation"] == l.generation
            && p["folderId"] == l.folder
            && p["projectRevision"] == l.revision
    };
    if matches!(action, "renew" | "chunk") {
        writable(db, &row, p)?;
        let mut held = leases()?;
        let index = held
            .iter()
            .position(matches)
            .context("Edit hold expired. Take control again")?;
        let l = &mut held[index];
        if action == "chunk" {
            let token = p["transfer"]
                .as_str()
                .context("Missing save id")?
                .parse::<Uuid>()?;
            let base = p["revision"].as_str().context("Missing file revision")?;
            if p["offset"] == 0 {
                l.transfer = Some((token, base.into(), String::new()));
            }
            let (key, revision, buffer) = l.transfer.as_mut().context("Restart the save")?;
            let chunk = p["text"].as_str().context("Missing text")?;
            ensure!(
                *key == token
                    && revision == base
                    && p["offset"] == buffer.len()
                    && buffer.len() + chunk.len() <= files::LIMIT,
                "Invalid or oversized save"
            );
            buffer.push_str(chunk);
        }
        l.expires = Instant::now() + LEASE_TIME;
        return Ok(json!({}));
    }
    if action == "save" {
        writable(db, &row, p)?;
        let text = {
            let mut held = leases()?;
            let lease = held
                .iter_mut()
                .find(|l| matches(l))
                .context("Take control before saving")?;
            let (key, base, text) = lease.transfer.take().context("Restart the save")?;
            ensure!(
                p["transfer"] == key.to_string()
                    && p["revision"] == base
                    && p["bytes"] == text.len(),
                "Incomplete save"
            );
            text
        };
        files::visible(&folder, &path).await?;
        let db = db.clone();
        let p = p.clone();
        return tokio::task::spawn_blocking(move || {
            files::save(&folder, &path, &text, &p["revision"], || {
                writable(&db, &row, &p)?;
                ensure!(
                    leases()?
                        .iter()
                        .any(|l| l.file == file && p["lease"] == l.id.to_string()),
                    "Edit hold expired"
                );
                Ok(())
            })
        })
        .await?;
    }
    if !matches!(action, "open" | "claim" | "check") {
        bail!("Unknown editor operation");
    }
    files::visible(&folder, &path).await?;
    let snapshot = tokio::task::spawn_blocking(move || files::read(&folder, &path)).await??;
    ensure!(scope(db, p)? == row, "Folder changed. Reopen Studio");
    match action {
        "open" => Ok(json!({"text":snapshot.text,"revision":snapshot.revision})),
        "check" => Ok(json!({"revision":snapshot.revision})),
        _ => {
            ensure!(
                p["revision"] == snapshot.revision,
                "File changed. Review the new version before editing"
            );
            let _admission = ADMISSION.lock().await;
            writable(db, &row, p)?;
            check_others(db, &file)?;
            let mut held = leases()?;
            // The scope was just revalidated. A previous project revision cannot renew.
            held.retain(|l| l.session != id || l.revision == p["projectRevision"]);
            ensure!(
                held.len() < 16 && !held.iter().any(|l| l.file == file),
                "Another editor has control of this file"
            );
            let key = Uuid::new_v4();
            held.push(Lease {
                session: id.into(),
                generation: p["generation"].as_i64().context("Missing generation")?,
                revision: p["projectRevision"].clone(),
                folder: p["folderId"].clone(),
                file,
                id: key,
                expires: Instant::now() + LEASE_TIME,
                transfer: None,
            });
            Ok(json!({"lease":key.to_string()}))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn active_work_blocks_only_overlapping_studio_edits() -> Result<()> {
        let db = std::sync::Arc::new(Mutex::new(crate::db::Db::open(":memory:".as_ref())?));
        let root = canonical(&std::env::temp_dir()).join("checkout");
        for (item, busy) in [
            (json!({"kind":"workflow","status":"inProgress"}), true),
            (
                json!({"kind":"workflow","status":"inProgress","paused":true}),
                false,
            ),
            (json!({"kind":"subagent","status":"inProgress"}), true),
            (json!({"kind":"subagent","status":"completed"}), false),
            (
                json!({"kind":"toolCall","status":"inProgress","background":true}),
                true,
            ),
        ] {
            db.lock().unwrap().put(
                "sessions",
                "s",
                &json!({"workspace":root,"state":{"current":true,"items":[item]}}),
            )?;
            assert_eq!(check_others(&db, &root.join("file")).is_err(), busy);
            check_others(&db, &root.with_file_name("other"))?;
        }
        Ok(())
    }
    #[test]
    fn reserves_secondary_folders_until_change_finishes() -> Result<()> {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let secondary = root.join("second");
        let change = reserve_change(
            &json!({"workspace":root.join("first"),"managedWorkspaces":[{"path":secondary}]}),
        )?;
        let held = || {
            CHANGES
                .lock()
                .unwrap()
                .iter()
                .any(|(_, path)| path == &canonical(&secondary))
        };
        assert!(held());
        drop(change);
        assert!(!held());
        Ok(())
    }
}
