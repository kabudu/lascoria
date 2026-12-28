//! Session-local observations. Only the desktop may opt in. No credentials,
//! free-form events, source text or tool commands enter the sampling store.
mod source;
use crate::{architecture, db, delivery, git, worker::SharedDb, workspace};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
const DAY: u64 = 86_400_000;
fn now() -> u64 {
    db::now_ms() as u64
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    name: String,
    metric: String,
    component: String,
    kind: String,
    input: String,
    series: String,
    port: u16,
    days: u64,
    limit: f64,
    change: u32,
    folder_id: Option<String>,
    depends_on: Vec<String>,
    environment: String,
    auto: bool,
    notify: bool,
}
#[derive(Serialize, Deserialize)]
struct Point {
    at: u64,
    value: f64,
    line: Option<u64>,
    sha: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Report {
    at: u64,
    text: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Service {
    id: String,
    config: Config,
    points: Vec<Point>,
    reports: Vec<Report>,
    checked: u64,
    failures: u32,
    muted: u64,
    maintenance: Vec<(u64, u64)>,
    deployments: Vec<Value>,
    origin: Option<String>,
}
#[derive(Default, Serialize, Deserialize)]
struct State {
    revision: u64,
    scope: String,
    services: Vec<Service>,
    seen: u64,
}
impl State {
    fn prune(&mut self, t: u64) -> bool {
        let mut changed = false;
        for s in &mut self.services {
            let cutoff = t.saturating_sub(s.config.days * DAY);
            let before = (
                s.points.len(),
                s.reports.len(),
                s.maintenance.len(),
                s.deployments.len(),
            );
            s.points.retain(|p| p.at >= cutoff);
            s.points.drain(..s.points.len().saturating_sub(240));
            s.reports.retain(|r| s.points.iter().any(|p| p.at == r.at));
            s.maintenance.retain(|m| m.1 >= cutoff);
            s.deployments
                .retain(|v| v["at"].as_u64().is_some_and(|n| n >= cutoff));
            changed |= before
                != (
                    s.points.len(),
                    s.reports.len(),
                    s.maintenance.len(),
                    s.deployments.len(),
                );
        }
        changed
    }
    fn store(&mut self, db: &db::Db, key: &str) -> Result<()> {
        self.revision += 1;
        let encoded = serde_json::to_string(&*self)?;
        ensure!(
            encoded.len() <= 512 * 1024,
            "Remove an old source before adding more data"
        );
        db.0.execute("INSERT INTO presentation(id,value) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET value=excluded.value", [key,&encoded])?;
        Ok(())
    }
}
fn load(db: &db::Db, key: &str) -> Result<State> {
    Ok(db
        .get("presentation", key)?
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_default())
}
// Expire forgotten or archived sessions' measurements even when the panel stays closed.
pub async fn retention(db: SharedDb) {
    loop {
        let mut after = "ops:".to_string();
        loop {
            let result = (|| -> Result<Option<String>> {
                let guard = db
                    .lock()
                    .map_err(|_| anyhow::anyhow!("Storage unavailable"))?;
                use rusqlite::OptionalExtension;
                let key: Option<String> = guard
                    .0
                    .query_row(
                        "SELECT id FROM presentation WHERE id>?1 AND id<'ops;' ORDER BY id LIMIT 1",
                        [&after],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(k) = &key
                    && let Ok(mut state) = load(&guard, k)
                    && state.prune(now())
                {
                    let _ = state.store(&guard, k);
                }
                Ok(key)
            })();
            let Ok(Some(next)) = result else { break };
            after = next;
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        tokio::time::sleep(Duration::from_secs(3600)).await;
    }
}
fn root(db: &db::Db, p: &Value, c: &Config) -> Result<PathBuf> {
    let mut args = p.clone();
    args["folderId"] = json!(c.folder_id);
    let row = architecture::scope(db, &args)?;
    let view = workspace::scoped(&row, c.folder_id.as_deref())?;
    workspace::check_trusted_root(&view)?;
    Ok(PathBuf::from(
        view["workspace"].as_str().context("Select a folder")?,
    ))
}
fn scope(db: &db::Db, p: &Value) -> Result<String> {
    let row = architecture::scope(db, p)?;
    ensure!(
        row["projectContext"].is_null() || p["projectRevision"].is_u64(),
        "Select the current project"
    );
    Ok(Sha256::digest(serde_json::to_vec(&row)?)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
async fn local(dir: &Path, args: &[&str]) -> Result<String> {
    let bytes = git::run_with_limit(
        dir,
        args,
        Duration::from_secs(3),
        git::Options {
            read_only: true,
            local_objects: true,
            literal_pathspecs: true,
            ..Default::default()
        },
        256 * 1024,
    )
    .await?;
    Ok(String::from_utf8(bytes)?)
}
async fn evidence(dir: &Path, s: &Service, t: u64) -> Result<Value> {
    let path = &s.config.component;
    ensure!(source::relative(path), "Choose a source file first");
    let point = s
        .points
        .iter()
        .find(|p| p.at == t)
        .context("Refresh observations")?;
    let log = local(
        dir,
        &[
            "log",
            "-6",
            "--format=%H %ct",
            &format!("--before=@{}", t / 1000),
            "--",
            path,
        ],
    )
    .await?;
    let changes: Vec<_> = log
        .lines()
        .filter_map(|l| {
            let (sha, date) = l.split_once(' ')?;
            let at = date.parse::<u64>().ok()?.checked_mul(1000)?;
            (at <= t).then(|| json!({"sha":sha,"at":at}))
        })
        .collect();
    let mut frame = Value::Null;
    if let (Some(sha), Some(line)) = (&point.sha, point.line)
        && line > 0
        && sha.len() == 40
        && sha.bytes().all(|b| b.is_ascii_hexdigit())
        && local(dir, &["merge-base", "--is-ancestor", sha, "HEAD"])
            .await
            .is_ok()
        && let Ok(blob) = local(dir, &["cat-file", "blob", &format!("{sha}:./{path}")]).await
        && let Some(text) = blob.lines().nth(line as usize - 1)
    {
        frame = json!({"sha":sha,"line":line,"text":text.chars().take(240).collect::<String>()});
    }
    Ok(json!({"changes":changes,"frame":frame}))
}
fn include_deployments(db: &db::Db, s: &mut Service, repo: Option<String>) -> Result<()> {
    if let Some(old) = &s.origin {
        ensure!(
            Some(old) == repo.as_ref(),
            "Repository changed. Review this source again."
        )
    }
    let Some(repo) = repo else { return Ok(()) };
    let rows = db
        .get("presentation", &format!("ship:history:{repo}"))?
        .unwrap_or_default();
    s.origin = Some(repo);
    for r in rows.as_array().into_iter().flatten() {
        if r["environment"] != s.config.environment
            || r["state"] != "verified"
            || !matches!(r["mode"].as_str(), Some("deploy" | "rollback"))
        {
            continue;
        }
        if let Some(at) = r["verifiedAt"].as_u64()
            && at <= now()
            && !s.deployments.iter().any(|v| v["at"] == at)
        {
            s.deployments
                .push(json!({"at":at,"sha":r["sha"],"mode":r["mode"]}));
        }
    }
    s.deployments.sort_by_key(|v| v["at"].as_u64());
    s.deployments
        .drain(..s.deployments.len().saturating_sub(32));
    Ok(())
}
static IO: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
pub async fn handle(db: &SharedDb, p: &Value) -> Result<Value> {
    let action = p["action"].as_str().context("Choose an action")?;
    let key = format!(
        "ops:{}",
        p["sessionId"].as_str().context("Select a session")?
    );
    let mut state = {
        let guard = db
            .lock()
            .map_err(|_| anyhow::anyhow!("Storage unavailable"))?;
        let identity = scope(&guard, p)?;
        let mut state = load(&guard, &key)?;
        if state.scope != identity && !state.services.is_empty() {
            if action == "read" {
                return Ok(
                    json!({"revision":state.revision,"services":[],"seen":0,"changed":true}),
                );
            }
            ensure!(
                action == "clear",
                "Project changed. Review the sources first"
            );
        }
        if action == "read" {
            if state.prune(now()) {
                state.store(&guard, &key)?
            }
            return Ok(serde_json::to_value(state)?);
        }
        ensure!(
            p["revision"] == state.revision,
            "Observations changed. Refresh before continuing."
        );
        state.scope = identity;
        state.prune(now());
        state
    };
    let t = now();
    let index = state.services.iter().position(|s| p["id"] == s.id);
    match action {
        "clear" => {
            state.services.clear();
            state.seen = 0;
        }
        "seen" => state.seen = t,
        "add" => {
            let c: Config =
                serde_json::from_value(p["config"].clone()).context("Check the source settings")?;
            source::validate(&c)?;
            ensure!(
                state.services.len() < 8
                    && c.depends_on.len() <= 7
                    && c.depends_on
                        .iter()
                        .all(|id| state.services.iter().any(|s| s.id == *id)),
                "Choose existing dependencies and up to eight sources"
            );
            ensure!(
                c.environment.len() <= 80 && !c.environment.chars().any(char::is_control),
                "Choose a short environment name"
            );
            ensure!(
                !state
                    .services
                    .iter()
                    .any(|s| s.config.name == c.name && s.config.metric == c.metric),
                "That service already tracks this measurement"
            );
            root(
                &*db.lock()
                    .map_err(|_| anyhow::anyhow!("Storage unavailable"))?,
                p,
                &c,
            )?;
            state.services.push(Service {
                id: uuid::Uuid::new_v4().to_string(),
                config: c,
                points: vec![],
                reports: vec![],
                checked: 0,
                failures: 0,
                muted: 0,
                maintenance: vec![],
                deployments: vec![],
                origin: None,
            });
        }
        "remove" => {
            let old = state.services.remove(index.context("Select a source")?);
            for s in &mut state.services {
                s.config.depends_on.retain(|v| *v != old.id)
            }
        }
        _ => {
            let s = &mut state.services[index.context("Select a source")?];
            match action {
                "report" => {
                    let at = p["at"].as_u64().context("Choose an incident")?;
                    let text = p["text"].as_str().context("Write a report")?;
                    ensure!(
                        text.len() <= 4096 && s.points.iter().any(|q| q.at == at),
                        "Select a retained observation and use a shorter report"
                    );
                    s.reports.retain(|r| r.at != at);
                    ensure!(
                        s.reports.len() < 6 || text.is_empty(),
                        "Clear an older report first"
                    );
                    if !text.is_empty() {
                        s.reports.push(Report {
                            at,
                            text: text.to_owned(),
                        })
                    }
                }
                "settings" => {
                    let c = &mut s.config;
                    c.auto = p["auto"].as_bool().context("Choose polling")?;
                    c.notify = p["notify"].as_bool().context("Choose alerts")?;
                    c.days = p["days"].as_u64().context("Choose retention")?;
                    source::validate(c)?;
                }
                "mute" | "maintenance" => {
                    let duration = p["duration"]
                        .as_u64()
                        .filter(|d| *d <= DAY)
                        .context("Choose up to one day")?;
                    if action == "mute" {
                        s.muted = if duration == 0 { 0 } else { t + duration }
                    } else if let Some(last) = s.maintenance.last_mut().filter(|m| m.1 > t) {
                        last.1 = t
                    } else if duration > 0 {
                        ensure!(s.maintenance.len() < 64, "Maintenance history full");
                        s.maintenance.push((t, t + duration))
                    }
                }
                "sample" | "evidence" => {
                    let _permit = IO.try_acquire().context("Another check is running")?;
                    let dir = root(
                        &*db.lock()
                            .map_err(|_| anyhow::anyhow!("Storage unavailable"))?,
                        p,
                        &s.config,
                    )?;
                    if action == "evidence" {
                        let value =
                            evidence(&dir, s, p["at"].as_u64().context("Choose a measurement")?)
                                .await?;
                        let guard = db
                            .lock()
                            .map_err(|_| anyhow::anyhow!("Storage unavailable"))?;
                        ensure!(
                            root(&guard, p, &s.config)? == dir
                                && scope(&guard, p)? == state.scope
                                && load(&guard, &key)?.revision == state.revision,
                            "Refresh before inspecting source"
                        );
                        return Ok(value);
                    }
                    ensure!(
                        t >= s.checked.saturating_add(2000),
                        "Wait a moment before checking again"
                    );
                    let data = source::sample(dir.clone(), s.config.clone()).await;
                    if !s.config.environment.is_empty() {
                        let repo =
                            local(&dir, &["config", "--local", "--get", "remote.origin.url"])
                                .await
                                .ok()
                                .and_then(|v| delivery::github_repository(v.trim()))
                                .map(|v| v.to_ascii_lowercase());
                        include_deployments(
                            &*db.lock()
                                .map_err(|_| anyhow::anyhow!("Storage unavailable"))?,
                            s,
                            repo,
                        )?;
                    }
                    ensure!(
                        root(
                            &*db.lock()
                                .map_err(|_| anyhow::anyhow!("Storage unavailable"))?,
                            p,
                            &s.config
                        )? == dir,
                        "Folder changed"
                    );
                    s.checked = now();
                    match data {
                        Ok(points) => {
                            let last = s.points.last().map_or(0, |q| q.at);
                            s.points.extend(points.into_iter().filter(|q| q.at > last));
                            s.failures = 0;
                        }
                        Err(_) => s.failures = s.failures.saturating_add(1),
                    }
                }
                _ => bail!("Unknown observation action"),
            }
        }
    }
    state.prune(now());
    let guard = db
        .lock()
        .map_err(|_| anyhow::anyhow!("Storage unavailable"))?;
    ensure!(
        scope(&guard, p)? == state.scope && load(&guard, &key)?.revision == state.revision,
        "Observations changed. Refresh before continuing."
    );
    state.store(&guard, &key)?;
    Ok(serde_json::to_value(state)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn stale_clear_cannot_rebind_expired_records() -> Result<()> {
        let db = db::Db::open(Path::new(":memory:"))?;
        let project = json!({"id":"p","revision":2,"folders":[{"id":"a","path":"new"}]});
        db.put("presentation", "project:p", &project)?;
        db.put(
            "sessions",
            "s",
            &json!({"lifecycle":"connected","projectContext":project}),
        )?;
        let config = json!({"name":"Old","metric":"latency","component":"","kind":"log","input":"old.log","series":"","port":9090,"limit":100,"days":1,"change":50,"auto":false,"notify":false,"dependsOn":[],"environment":""});
        let old = json!({"scope":"old","revision":4,"seen":0,"services":[{"config":config,"id":"x","points":[{"at":1,"value":42}],"checked":1,"failures":0,"muted":0,"maintenance":[],"reports":[],"deployments":[]}]});
        db.put("presentation", "ops:s", &old)?;
        let db = std::sync::Arc::new(std::sync::Mutex::new(db));
        let mut p = json!({"sessionId":"s","folderId":"a","projectRevision":2,"action":"clear","revision":3});
        assert!(handle(&db, &p).await.is_err());
        assert_eq!(db.lock().unwrap().get("presentation", "ops:s")?, Some(old));
        p["action"] = json!("read");
        let hidden = handle(&db, &p).await?;
        assert_eq!(hidden["changed"], true);
        assert_eq!(hidden["services"], json!([]));
        p["action"] = json!("clear");
        p["revision"] = json!(4);
        assert_eq!(handle(&db, &p).await?["services"], json!([]));
        p["projectRevision"] = json!(1);
        p["action"] = json!("read");
        assert!(handle(&db, &p).await.is_err());
        Ok(())
    }
}
