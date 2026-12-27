//! On-demand Delivery perspective. No file paths or repository identities supplied by the UI.
mod local;
mod remote;
use crate::{base_update, db, delivery, git, mission, studio, worker::SharedDb, workspace};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};

struct Scope<'a> {
    root: &'a Path,
    db: &'a SharedDb,
    row: &'a Value,
    head: String,
    branch: String,
    key: String,
    repo_key: String,
}
fn hash(v: &Value) -> String {
    delivery::hex(&Sha256::digest(v.to_string().as_bytes()))
}
fn field<'a>(p: &'a Value, k: &str) -> Result<&'a str> {
    p[k].as_str()
        .filter(|v| !v.trim().is_empty() && !v.contains('\0'))
        .with_context(|| format!("Enter a valid {k}"))
}
async fn command(root: &Path, args: &[&str], read_only: bool) -> Result<String> {
    let mut safe = vec![
        "-c",
        "submodule.recurse=false",
        "-c",
        "rerere.enabled=false",
        "-c",
        "maintenance.auto=false",
        "-c",
        "gc.auto=0",
        "-c",
        "rebase.autoSquash=false",
        "-c",
        "rebase.autoStash=false",
    ];
    safe.extend_from_slice(args);
    let data = git::run_with_limit(
        root,
        &safe,
        Duration::from_secs(14),
        git::Options {
            read_only,
            local_objects: true,
            literal_pathspecs: true,
            ..Default::default()
        },
        512 * 1024,
    )
    .await?;
    String::from_utf8(data).context("Choose a smaller UTF-8 text change")
}
impl Scope<'_> {
    async fn read(&self, args: &[&str]) -> Result<String> {
        command(self.root, args, true).await
    }
    async fn execute(&self, args: &[&str]) -> Result<String> {
        command(self.root, args, false).await
    }
    fn get(&self, key: &str) -> Result<Value> {
        Ok(self
            .db
            .lock()
            .unwrap()
            .get("presentation", key)?
            .unwrap_or(Value::Null))
    }
    fn put(&self, key: &str, v: &Value) -> Result<()> {
        self.db.lock().unwrap().put("presentation", key, v)
    }
    async fn resolve(&self, name: &str) -> Result<String> {
        ensure!(
            name.len() <= 256
                && !name.starts_with('-')
                && !name.contains("..")
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._/-@{}~^".contains(&b)),
            "Use a branch, tag or commit ID"
        );
        let sha = self
            .read(&[
                "rev-parse",
                "--verify",
                "--end-of-options",
                &format!("{name}^{{commit}}"),
            ])
            .await?;
        Ok(sha.trim().into())
    }
    async fn status(&self) -> Result<String> {
        self.read(&["status", "--porcelain=v1", "-z", "--untracked-files=all"])
            .await
    }
}
// A superseded rehearsal and its secondary folders are still reserved. Only
// the current default integration may use mission-gated delivery actions.
fn check_scope(db: &SharedDb, row: &Value, action: &str) -> Result<()> {
    if mission::integration_session(db, row)? {
        ensure!(
            mission::integration_worktree(db, row)?
                && matches!(
                    action,
                    "comment"
                        | "removeNote"
                        | "abandon"
                        | "rerun"
                        | "configure"
                        | "publish"
                        | "dispatch"
                ),
            "Use the current mission integration and its default folder for delivery"
        );
        workspace::local_idle(db, row)
    } else {
        workspace::idle(db, row)
    }
}
pub async fn handle(db: &SharedDb, row: &Value, p: &Value, id: &str) -> Result<Value> {
    ensure!(
        p.to_string().len() < 60 * 1024
            && (!row["projectContext"].is_object() || row["folder"].is_object()),
        "Select one project folder and a smaller request"
    );
    static QUERIES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    static REMOTE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    static CHANGES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    let pool = match p["action"].as_str() {
        Some("map" | "compare" | "conflict") => &QUERIES,
        Some("checks" | "jobs" | "log" | "history" | "artifacts") => &REMOTE,
        _ => &CHANGES,
    };
    let _slot = pool
        .try_acquire()
        .context("Delivery is busy. Try again shortly")?;
    workspace::check_trusted_root(row)?;
    let root = Path::new(field(row, "workspace")?);
    let session = field(row, "id")?;
    let action = field(p, "action")?;
    let top = command(root, &["rev-parse", "--show-toplevel"], true).await?;
    ensure!(
        dunce::canonicalize(top.trim_end_matches(['\r', '\n']))? == root,
        "Select a repository root for Delivery"
    );
    let common = command(
        root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        true,
    )
    .await?;
    let repo_key = format!(
        "ship:{}",
        hash(&json!(dunce::canonicalize(
            common.trim_end_matches(['\r', '\n'])
        )?))
    );
    let key = format!(
        "{repo_key}:{}",
        hash(&json!([session, root, p["folderId"]]))
    );
    let head = command(root, &["rev-parse", "--verify", "HEAD"], true)
        .await?
        .trim()
        .to_owned();
    let branch = command(root, &["branch", "--show-current"], true)
        .await?
        .trim()
        .to_owned();
    let s = Scope {
        root,
        db,
        row,
        head,
        branch,
        key,
        repo_key,
    };
    match action {
        "map" => return s.map().await,
        "compare" => return s.compare(p).await,
        "conflict" => return s.conflict(p).await,
        "checks" | "jobs" | "log" | "artifacts" | "history" => {
            return s.remote_read(action, p).await;
        }
        _ => {}
    }
    let receipt =
        json!({"sessionId":session,"folderId":p["folderId"],"action":action,"digest":hash(p)});
    ensure!(
        !id.is_empty()
            && id.len() <= 100
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
        "Stable request ID required"
    );
    if let Some(old) = db.lock().unwrap().get("commands", id)? {
        db::same_request(&old, "workspace/ship", &receipt)?;
        return Ok(old);
    }
    ensure!(
        row["missionAlternative"].is_null(),
        "Carry the selected approach into the integration first"
    );
    check_scope(db, row, action)?;
    ensure!(
        !delivery::running(db, session)?,
        "Wait for the current delivery to finish"
    );
    let remote = matches!(
        action,
        "abandon" | "rerun" | "configure" | "publish" | "dispatch"
    );
    if remote {
        mission::delivery_gate(db, row).await?;
    }
    let lock = studio::ADMISSION.lock().await;
    studio::check_turn(row)?;
    studio::check_delivery(db, root)?;
    let _change = studio::reserve_change(row)?;
    drop(lock);
    let plan = if remote {
        s.remote_plan(action, p).await?
    } else {
        s.plan(action, p).await?
    };
    let mut intent = p.clone();
    intent
        .as_object_mut()
        .context("Request required")?
        .remove("confirm");
    let digest = hash(&json!([s.key, s.branch, s.head, intent, plan]));
    if p.get("confirm").is_none() {
        return Ok(json!({"preview":plan,"confirm":digest,"head":s.head,"branch":s.branch}));
    }
    ensure!(
        p["confirm"] == digest,
        "The target or your changes have moved. Review again"
    );
    workspace::check_trusted_root(row)?;
    ensure!(
        s.resolve("HEAD").await? == s.head
            && s.read(&["branch", "--show-current"]).await?.trim() == s.branch,
        "Branch changed. Review again"
    );
    check_scope(db, row, action)?;
    if let Some(old) = workspace::begin(db, id, "workspace/ship", &receipt, session)? {
        return Ok(old);
    }
    let result = if remote {
        s.remote_apply(action, p, &plan).await
    } else {
        s.apply(action, p, &plan).await
    };
    workspace::finish(db, id, result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn superseded_integrations_remain_reserved() -> Result<()> {
        let db = std::sync::Arc::new(std::sync::Mutex::new(db::Db::open(Path::new(":memory:"))?));
        let row = json!({"id":"previous","state":{"current":true},"projectContext":{"id":"fixture"},"managedWorkspace":{"path":"second"},"managedWorkspaces":[{"path":"first"},{"path":"second"}]});
        check_scope(&db, &row, "stash")?;
        db.lock().unwrap().put("presentation","mission:fixture",&json!({"revision":2,"goal":"Review only","tasks":[],"supersededIntegrations":["previous"]}))?;
        for action in ["merge", "stash", "commit", "publish", "dispatch"] {
            assert!(
                check_scope(&db, &row, action)
                    .unwrap_err()
                    .to_string()
                    .contains("current mission")
            );
        }
        Ok(())
    }
}
