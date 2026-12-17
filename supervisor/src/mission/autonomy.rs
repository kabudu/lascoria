//! Run authority is process-local. A durable plan alone never authorises a new turn.
use super::*;
use std::sync::{LazyLock, Mutex};
use uuid::Uuid;

use std::time::{Duration, Instant};

struct Lease {
    id: String,
    heartbeat: Instant,
    permissions: BTreeMap<String, String>,
    idle: Option<(String, u64, Instant, Option<String>)>,
}

impl Lease {
    fn current(&self, id: &str) -> bool {
        self.id == id && self.heartbeat.elapsed() < Duration::from_secs(45)
    }
}

static ARMED: LazyLock<Mutex<BTreeMap<String, Lease>>> = LazyLock::new(Default::default);

fn permission_key(row: &Value) -> Option<&str> {
    let access = &row["state"]["permissions"];
    if access["current"] != true {
        return None;
    }
    access["key"].as_str().filter(|s| !s.is_empty())
}

fn access_current(project: &str, run: &Run, rows: &Rows) -> bool {
    ARMED.lock().unwrap().get(project).is_some_and(|lease| {
        lease.current(&run.id)
            && lease
                .permissions
                .iter()
                .all(|(id, key)| rows.get(id).and_then(permission_key) == Some(key.as_str()))
    })
}

const MAX_RUNS: usize = 4;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Limits {
    parallel: usize,
    launches: usize,
    minutes: u64,
    tokens: u64,
    guided: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct Run {
    id: String,
    started: u64,
    project_revision: Value,
    limits: Option<Limits>,
    holds: BTreeSet<String>,
    memory: Vec<Decision>,
    attempts: Vec<Attempt>,
    outcome_revision: u64,
    outcome_offset: usize,
    outcome_starts: usize,
    outcome_tokens: u64,
    outcome_unknown: bool,
    history: Vec<Value>,
    reason: String,
    #[serde(skip)]
    retire: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Decision {
    id: String,
    text: String,
    tasks: BTreeSet<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    task_id: String,
    request_id: String,
    started: u64,
    ended: Option<u64>,
    tokens: Option<u64>,
    #[serde(default)]
    last_turn: Option<String>,
    #[serde(default)]
    partial: bool,
    state: String,
}

fn now() -> u64 {
    crate::db::now_ms() as u64
}

impl Run {
    pub(super) fn outcome_idle(&self, project: &str) -> bool {
        !self.armed(project) && self.attempts.iter().all(|a| a.ended.is_some())
    }
    pub(super) fn join_outcome(&mut self, revision: u64) {
        if self.outcome_revision != revision {
            self.outcome_revision = revision;
            self.outcome_offset = self.attempts.len();
            self.outcome_starts = 0;
            self.outcome_tokens = 0;
            self.outcome_unknown = false;
        }
    }
    pub(super) fn outcome_usage(&self, revision: u64) -> (usize, usize, u64, bool) {
        if self.outcome_revision != revision {
            return (0, 0, 0, false);
        }
        let mut usage = (
            self.outcome_starts,
            0,
            self.outcome_tokens,
            self.outcome_unknown,
        );
        for a in self.attempts.iter().skip(self.outcome_offset) {
            usage.0 = usage.0.saturating_add(1);
            usage.1 += usize::from(a.ended.is_none());
            usage.2 = usage.2.saturating_add(a.tokens.unwrap_or_default());
            usage.3 |= a.ended.is_some() && (a.tokens.is_none() || a.partial);
        }
        usage
    }
    fn roll_over(&mut self) {
        let (starts, _, tokens, unknown) = self.outcome_usage(self.outcome_revision);
        self.outcome_starts = starts;
        self.outcome_tokens = tokens;
        self.outcome_unknown = unknown;
        self.outcome_offset = 0;
        self.attempts.clear();
    }

    pub(super) fn event(&mut self, label: &str, task: Option<&str>) {
        if self.history.len() >= 128 {
            self.history.remove(0);
        }
        self.history
            .push(json!({"at":now(),"label":label,"taskId":task}));
    }
    fn armed(&self, project: &str) -> bool {
        ARMED
            .lock()
            .unwrap()
            .get(project)
            .is_some_and(|l| l.current(&self.id))
    }
    pub(super) fn stored(&mut self, project: &str) {
        if std::mem::take(&mut self.retire) {
            ARMED.lock().unwrap().remove(project);
        }
    }
    pub(super) fn invalidate(&mut self, reason: &str) {
        if self.limits.is_some() {
            self.retire = true;
            self.reason = reason.into();
            self.event(reason, None);
        }
    }
    pub(super) fn edit(&mut self, tasks: &[Task]) {
        self.invalidate("Plan changed. Review before resuming.");
        let exists = |id: &String| tasks.iter().any(|t| t.spec.id == *id);
        self.holds.retain(exists);
        self.memory.retain(|d| d.tasks.iter().all(exists));
    }
    pub(super) fn context(&self, id: &str, text: &mut String) {
        for decision in &self.memory {
            if decision.tasks.is_empty() || decision.tasks.contains(id) {
                text.push_str("\n\nProject decision: ");
                text.push_str(&decision.text);
            }
        }
    }
    fn usage(&self) -> u64 {
        self.attempts
            .iter()
            .filter_map(|a| a.tokens)
            .fold(0, u64::saturating_add)
    }
    fn settling(&self, at: u64) -> bool {
        self.attempts.iter().any(|a| {
            (a.partial || a.tokens.is_none())
                && a.ended.is_some_and(|end| at.saturating_sub(end) < 10_000)
        })
    }
    fn blocked(&self, at: u64) -> Option<&'static str> {
        let limits = self.limits.as_ref()?;
        if self.attempts.len() >= limits.launches {
            return Some("Start limit reached");
        }
        if at < self.started || at - self.started >= limits.minutes.saturating_mul(60_000) {
            return Some("Time limit reached");
        }
        if self.usage() >= limits.tokens {
            return Some("Token limit reached");
        }
        if self
            .attempts
            .iter()
            .any(|a| a.ended.is_some() && (a.partial || a.tokens.is_none()))
        {
            return Some("Missing token counts. Review before starting a new run.");
        }
        None
    }
    pub(super) fn view(&self, project: &str) -> Value {
        let armed = self.armed(project);
        let slots = capacity(self);
        let reason = self.blocked(now()).unwrap_or_else(|| {
            if self.limits.is_none() {
                ""
            } else if !self.reason.is_empty() {
                &self.reason
            } else if !armed {
                "Review and resume to authorise new starts."
            } else if slots == 0 {
                "Waiting for your Muse allowance to reset."
            } else {
                ""
            }
        });
        json!({"armed":armed,"reason":reason,"tokens":self.usage(),"capacity":slots})
    }
    pub(super) fn manual_correction(&mut self, params: &Value) -> Result<()> {
        ensure!(
            params.get("runId").is_none(),
            "Corrections require an explicit manual start"
        );
        if self.limits.is_some() {
            ensure!(
                params["returnToManual"] == true,
                "Confirm the switch to manual for this correction"
            );
            self.invalidate("Manual correction");
            self.limits = None;
        }
        Ok(())
    }
    pub(super) fn reserve(&mut self, task: &str, id: &str) {
        if self.limits.is_none() {
            return;
        }
        self.attempts.push(Attempt {
            task_id: task.into(),
            request_id: id.into(),
            started: now(),
            ended: None,
            tokens: None,
            last_turn: None,
            partial: false,
            state: "starting".into(),
        });
        self.event("Start requested", Some(task));
    }
}

fn capacity(run: &Run) -> usize {
    let host = std::thread::available_parallelism().map_or(1, usize::from);
    let requested = run.limits.as_ref().map_or(1, |l| l.parallel);
    let pressured = run
        .attempts
        .iter()
        .rev()
        .take(3)
        .any(|a| a.state == "stopped");
    let quota = crate::usage::latest();
    let available = provider_capacity(&quota["usage"], now());
    if available == 0 {
        return 0;
    }
    if pressured || available == 1 {
        1
    } else {
        requested.min(host.div_ceil(2))
    }
}

fn provider_capacity(usage: &Value, at: u64) -> usize {
    let used = ["window", "weekly"]
        .iter()
        .map(|key| &usage[key])
        .filter(|v| v["resetsAtMs"].as_u64().is_some_and(|reset| reset > at))
        .filter_map(|v| v["usedPercent"].as_u64())
        .max()
        .unwrap_or_default();
    match used {
        100.. => 0,
        90.. => 1,
        _ => 4,
    }
}

pub(crate) fn disarm_all() {
    ARMED.lock().unwrap().clear();
}

pub(super) fn control(db: &Db, project: &str, params: &Value) -> Result<Value> {
    let (mut plan, saved) = load(db, project)?;
    if !matches!(params["action"].as_str(), Some("pause" | "manual"))
        || params["runId"] != plan.run.id
    {
        verify_revision(&plan, params)?;
    }
    let rows = load_rows(db, project, &plan)?;
    reconcile(db, &mut plan, &rows)?;
    let run = &mut plan.run;
    let mut arm = false;
    match params["action"].as_str().unwrap_or_default() {
        "start" => {
            ensure!(
                !run.armed(project) && !plan.tasks.is_empty(),
                "Pause the mission before changing limits"
            );
            ensure!(
                run.attempts.iter().all(|a| a.ended.is_some()),
                "Check outstanding starts before resetting budgets"
            );
            let limits: Limits = serde_json::from_value(params["limits"].clone())?;
            ensure!(
                (1..=4).contains(&limits.parallel)
                    && (1..=48).contains(&limits.launches)
                    && (1..=1440).contains(&limits.minutes)
                    && (1..=100_000_000).contains(&limits.tokens),
                "Choose valid mission limits"
            );
            run.id = Uuid::new_v4().to_string();
            run.project_revision = saved["revision"].clone();
            run.started = now();
            run.roll_over();
            run.limits = Some(limits);
            run.event("Run authorised", None);
            arm = true;
        }
        "resume" => {
            ensure!(!run.armed(project), "Pause the mission before resuming");
            ensure!(
                run.project_revision == saved["revision"],
                "Project changed. Review the folders and start a new run."
            );
            ensure!(
                run.limits.is_some() && run.blocked(now()).is_none(),
                "Review the run limits first"
            );
            run.project_revision = saved["revision"].clone();
            run.id = Uuid::new_v4().to_string();
            run.event("Resumed", None);
            arm = true;
        }
        "pause" => run.invalidate("Paused"),
        "manual" => {
            run.invalidate("Manual starts");
            run.limits = None;
        }
        "hold" | "release" => {
            let id = uuid(&params["taskId"])?;
            ensure!(
                plan.tasks.iter().any(|t| t.spec.id == id),
                "Task no longer present"
            );
            if params["action"] == "hold" {
                run.holds.insert(id.into());
                run.event("Checkpoint set", Some(id));
            } else {
                run.holds.remove(id);
                run.event("Checkpoint released", Some(id));
            }
        }
        "remember" => {
            ensure!(
                run.memory.len() < 16,
                "Remove a decision before adding another"
            );
            let tasks: BTreeSet<String> = serde_json::from_value(params["tasks"].clone())?;
            ensure!(
                tasks
                    .iter()
                    .all(|id| plan.tasks.iter().any(|t| t.spec.id == *id)),
                "Unknown task"
            );
            run.memory.push(Decision {
                id: Uuid::new_v4().to_string(),
                text: required(&params["text"], 800, "Decision")?,
                tasks,
            });
            run.event("Decision saved", None);
        }
        "forget" => {
            let index = run
                .memory
                .iter()
                .position(|d| params["decisionId"] == d.id)
                .context("Decision no longer present")?;
            run.memory.remove(index);
            run.event("Decision removed", None);
        }
        _ => anyhow::bail!("Unknown mission action"),
    }
    if arm {
        let permissions = plan
            .tasks
            .iter()
            .filter(|t| t.launch.is_none())
            .filter_map(|t| t.spec.session_id.as_ref())
            .map(|id| {
                let key = rows.get(id).and_then(permission_key).context(
                    "Reconnect the assigned sessions so Muse can confirm their permissions",
                )?;
                ensure!(
                    params["permissions"][id] == key,
                    "Session access changed. Refresh and review permissions."
                );
                Ok((id.clone(), key.to_owned()))
            })
            .collect::<Result<BTreeMap<_, _>>>()?;
        let mut active = ARMED.lock().unwrap();
        active.retain(|_, l| l.current(&l.id));
        ensure!(
            active.contains_key(project) || active.len() < MAX_RUNS,
            "Pause another mission first"
        );
        run.reason.clear();
        let id = run.id.clone();
        store(db, project, &mut plan)?;
        active.insert(
            project.into(),
            Lease {
                id,
                heartbeat: Instant::now(),
                permissions,
                idle: None,
            },
        );
    } else {
        store(db, project, &mut plan)?;
    }
    Ok(json!({"revision":plan.revision,"runId":plan.run.id}))
}

type Rows = BTreeMap<String, Value>;

pub(super) fn reconcile(db: &Db, plan: &mut Plan, rows: &Rows) -> Result<bool> {
    let mut events = Vec::new();
    let mut changed = false;
    for attempt in &mut plan.run.attempts {
        let settled = attempt.ended.is_some() && attempt.tokens.is_some() && !attempt.partial;
        let linked = plan
            .tasks
            .iter()
            .find(|t| t.spec.id == attempt.task_id)
            .and_then(|t| {
                let launch = t
                    .launch
                    .as_ref()
                    .filter(|l| l.request_id == attempt.request_id)?;
                Some((launch, rows.get(t.spec.session_id.as_ref()?)?))
            });
        let Some((launch, row)) = linked else {
            if attempt.ended.is_none() {
                attempt.ended = Some(now());
                attempt.state = "unconfirmed".into();
                events.push(("Start no longer linked", attempt.task_id.clone()));
                changed = true;
            }
            continue;
        };
        if settled
            && attempt.last_turn.as_deref().is_some_and(|last| {
                row["state"]["turns"]
                    .as_array()
                    .and_then(|turns| turns.last())
                    .is_some_and(|t| t["turnId"] == last)
            })
        {
            continue;
        }
        let (command, observed) = mission_turn(db, row, launch)?;
        if settled && observed.is_none() {
            continue;
        }
        let state = observed
            .as_ref()
            .map(|v| &v["terminal"])
            .unwrap_or(&Value::Null);
        let turn_id = observed.as_ref().and_then(|v| v["turnId"].as_str());
        if turn_id.is_some() && attempt.last_turn.as_deref() != turn_id {
            if attempt.last_turn.is_some() {
                attempt.ended = None;
                attempt.partial = true;
                attempt.state = "continuing".into();
            }
            attempt.last_turn = turn_id.map(str::to_owned);
            changed = true;
        }
        if let Some(tokens) = observed
            .as_ref()
            .and_then(|entry| entry["missionTokens"].as_u64())
            && (attempt.partial || Some(tokens) > attempt.tokens)
        {
            attempt.tokens = attempt.tokens.max(Some(tokens));
            attempt.partial = false;
            changed = true;
        }
        let rejected = command
            .as_ref()
            .is_some_and(|cmd| cmd["status"] == "rejected");
        let next = if state == "completed" {
            "completed"
        } else if state.is_string() || rejected {
            "stopped"
        } else if turn_id.is_some() {
            "running"
        } else {
            "starting"
        };
        if next != attempt.state {
            if matches!(next, "completed" | "stopped") {
                attempt.ended = Some(now());
            }
            if rejected && turn_id.is_none() {
                attempt.tokens = Some(0);
            }
            attempt.state = next.into();
            events.push((next, attempt.task_id.clone()));
            changed = true;
        }
    }
    for (label, id) in events {
        plan.run.event(label, Some(&id));
    }
    Ok(changed)
}

fn available(plan: &Plan, rows: &Rows, index: usize) -> bool {
    let task = &plan.tasks[index];
    let Some(row) = task.spec.session_id.as_ref().and_then(|id| rows.get(id)) else {
        return false;
    };
    if task.launch.is_some()
        || plan.run.holds.contains(&task.spec.id)
        || plan
            .alternatives
            .get(&task.spec.id)
            .is_some_and(|e| e.open())
        || row["lifecycle"] != "connected"
        || row["state"]["current"] != true
        || !row["state"]["activeTurnId"].is_null()
        || !task.spec.depends_on.iter().all(|id| {
            plan.tasks
                .iter()
                .any(|t| t.spec.id == *id && t.evidence.is_some())
        })
    {
        return false;
    }
    let mut busy = BTreeSet::new();
    for (i, other) in plan.tasks.iter().enumerate() {
        if i == index {
            continue;
        }
        let Some((peer_id, peer)) = other
            .spec
            .session_id
            .as_ref()
            .and_then(|id| rows.get_key_value(id))
        else {
            continue;
        };
        let pending = plan
            .run
            .attempts
            .iter()
            .any(|a| a.task_id == other.spec.id && a.ended.is_none());
        if (pending || !peer["state"]["activeTurnId"].is_null())
            && busy.insert(peer_id)
            && !separate(peer, row)
        {
            return false;
        }
    }
    busy.len() < capacity(&plan.run)
}

pub(super) fn admit(
    plan: &Plan,
    project: &str,
    saved: &Value,
    params: &Value,
    rows: &Rows,
    index: usize,
) -> Result<()> {
    let run = &plan.run;
    ensure!(
        !run.holds.contains(&plan.tasks[index].spec.id),
        "Release the checkpoint first"
    );
    let bounded = params.get("runId").is_some();
    let Some(limits) = &run.limits else {
        ensure!(!bounded, "This mission is manual");
        return Ok(());
    };
    ensure!(
        access_current(project, run, rows) && saved["revision"] == run.project_revision,
        "Review and resume the mission first"
    );
    ensure!(
        params["runId"] == run.id && (params["guided"] == true) == limits.guided,
        "Run authority changed"
    );
    if let Some(reason) = run.blocked(now()) {
        anyhow::bail!("{reason}")
    }
    let session = plan.tasks[index]
        .spec
        .session_id
        .as_ref()
        .context("Assign a session first")?;
    ensure!(
        ARMED
            .lock()
            .unwrap()
            .get(project)
            .is_some_and(|l| l.permissions.contains_key(session)),
        "Session changed. Review permissions before resuming."
    );
    ensure!(capacity(run) > 0, "Wait for the Muse allowance to reset");
    ensure!(available(plan, rows, index), "This workstream is not ready");
    Ok(())
}

pub(super) fn advance(db: &Db, project: &str, params: &Value) -> Result<Value> {
    let id = params["runId"].as_str().context("Run identity required")?;
    {
        let mut active = ARMED.lock().unwrap();
        let Some(lease) = active.get_mut(project).filter(|l| l.current(id)) else {
            return Ok(json!({"stop":true}));
        };
        lease.heartbeat = Instant::now();
        // A waiting mission needs no session projections until the journal changes.
        if let Some((version, revision, last, waiting)) = &lease.idle
            && *version == db.version()
            && last.elapsed() < Duration::from_secs(10)
        {
            return Ok(json!({"stop":false,"revision":revision,"waitingForOutcome":waiting}));
        }
        lease.idle = None;
    }
    let (mut plan, saved) = load(db, project)?;
    if !plan.run.armed(project) || params["runId"] != plan.run.id {
        return Ok(json!({"stop":true}));
    }
    let rows = load_rows(db, project, &plan)?;
    let changed = reconcile(db, &mut plan, &rows)?;
    let idle = plan.run.attempts.iter().all(|a| a.ended.is_some());
    let at = now();
    let blocked = plan.run.blocked(at);
    let settling = plan.run.settling(at);
    let stop = if !access_current(project, &plan.run, &rows) {
        Some("Session access changed. Review permissions before resuming.")
    } else if saved["revision"] != plan.run.project_revision {
        Some("Project changed")
    } else if settling {
        None
    } else if idle && plan.tasks.iter().all(|t| t.launch.is_some()) {
        Some("No more tasks to start")
    } else if idle {
        blocked
    } else {
        None
    };
    if let Some(reason) = stop {
        plan.run.invalidate(reason);
    }
    if stop.is_some() {
        store(db, project, &mut plan)?;
    } else if changed {
        // Usage samples are not edits. Keep the revision stable during a turn.
        db.put(
            "presentation",
            &format!("mission:{project}"),
            &serde_json::to_value(&plan)?,
        )?;
    }
    let mut result = json!({"stop":stop.is_some(),"revision":plan.revision});
    if changed && stop.is_none() {
        result["telemetry"] = json!({"run":plan.run,"status":plan.run.view(project)});
    }
    if stop.is_none()
        && blocked.is_none()
        && plan.run.limits.as_ref().is_some_and(|l| !l.guided)
        && let Some((_, task)) = plan
            .tasks
            .iter()
            .enumerate()
            .find(|(i, _)| available(&plan, &rows, *i))
    {
        if let Some(reason) = outcome::waiting(db, project)? {
            result["waitingForOutcome"] = json!(reason);
        } else {
            result["launch"] = json!({"id":Uuid::new_v4().to_string(),"params":{"scheduled":true,"sessionId":task.spec.session_id,
            "taskId":task.spec.id,"revision":plan.revision,"projectId":project,"runId":plan.run.id}});
        }
    }
    if stop.is_none()
        && result.get("launch").is_none()
        && idle
        && !settling
        && let Some(lease) = ARMED.lock().unwrap().get_mut(project)
    {
        lease.idle = Some((
            db.version(),
            plan.revision,
            Instant::now(),
            result["waitingForOutcome"].as_str().map(str::to_owned),
        ));
    }
    Ok(result)
}

// A definite pre-dispatch rejection needs a checkpoint, not an ambiguous-start stop.
pub(super) fn hold_stale(db: &Db, project: &str, params: &Value) -> Result<()> {
    let (mut plan, _) = load(db, project)?;
    verify_revision(&plan, params)?;
    let task = uuid(&params["taskId"])?;
    if plan.run.armed(project)
        && params["runId"] == plan.run.id
        && plan.run.holds.insert(task.into())
    {
        plan.run.event("Upstream evidence changed", Some(task));
        store(db, project, &mut plan)?;
    }
    Ok(())
}

pub(crate) fn failed(db: &Db, params: &Value) -> Result<Value> {
    let project = uuid(&params["projectId"])?;
    let (mut plan, _) = load(db, project)?;
    if plan.run.armed(project) && params["runId"] == plan.run.id {
        if let Some(rev) = params["revision"].as_u64()
            && rev != plan.revision
            && !plan.tasks.iter().any(|t| {
                t.launch
                    .as_ref()
                    .is_some_and(|l| params["requestId"] == l.request_id)
            })
        {
            return Ok(json!({"changed":true}));
        }
        plan.run.invalidate(if params.get("requestId").is_some() {
            "Start could not be confirmed. Check the task before resuming."
        } else {
            "Mission check interrupted. Check your connection and sign-in before resuming."
        });
        store(db, project, &mut plan)?;
    }
    Ok(Value::Null)
}

// Resolve once per launch, outside the journal lock. A preview from advance is
// advisory. Only the final admission uses these canonical workspace paths.
pub(super) async fn roots(rows: &Rows) -> Result<Rows> {
    let paths: Rows = rows
        .iter()
        .map(|(id, row)| (id.clone(), row["managedWorkspaces"].clone()))
        .collect();
    Ok(tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|(id, roots)| {
                let resolved = roots.as_array().and_then(|entries| {
                    entries
                        .iter()
                        .map(|entry| {
                            let path = Path::new(entry["path"].as_str()?);
                            if !path.is_absolute() {
                                return None;
                            }
                            Some(json!({"path":dunce::canonicalize(path).ok()?.to_str()?}))
                        })
                        .collect::<Option<Vec<_>>>()
                });
                (id, json!(resolved))
            })
            .collect()
    })
    .await?)
}

fn separate(a: &Value, b: &Value) -> bool {
    let (Some(left), Some(right)) = (
        a["managedWorkspaces"].as_array(),
        b["managedWorkspaces"].as_array(),
    ) else {
        return false;
    };
    !left.is_empty()
        && !right.is_empty()
        && left.iter().all(|x| {
            right.iter().all(|y| {
                let (Some(x), Some(y)) = (x["path"].as_str(), y["path"].as_str()) else {
                    return false;
                };
                let x = x.to_lowercase();
                let y = y.to_lowercase();
                !Path::new(&x).starts_with(&y) && !Path::new(&y).starts_with(&x)
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> Limits {
        Limits {
            parallel: 2,
            minutes: 10,
            tokens: 50,
            launches: 2,
            guided: false,
        }
    }
    #[test]
    fn ceilings_are_inclusive_and_missing_usage_stops_new_work() {
        let mut run = Run {
            started: 100,
            limits: Some(limits()),
            ..Run::default()
        };
        assert_eq!(run.blocked(99), Some("Time limit reached"));
        assert_eq!(run.blocked(600_100), Some("Time limit reached"));
        assert_eq!(run.blocked(600_099), None);
        run.reserve("a", "one");
        run.attempts[0].ended = Some(150);
        assert!(run.blocked(200).is_some());
        assert!(run.settling(200));
        assert!(!run.settling(10150));
        run.attempts[0].tokens = Some(49);
        assert_eq!(run.blocked(200), None);
        run.attempts[0].tokens = Some(50);
        assert_eq!(run.blocked(200), Some("Token limit reached"));
        run.reserve("b", "two");
        assert_eq!(run.blocked(200), Some("Start limit reached"));
        for _ in 0..500 {
            run.event("Pause", None);
        }
        assert_eq!(run.history.len(), 128);
    }
    #[test]
    fn run_reset_cannot_restore_shared_budget() {
        let mut run = Run {
            limits: Some(limits()),
            ..Run::default()
        };
        run.reserve("old", "before");
        run.join_outcome(3);
        run.reserve("task", "a");
        run.attempts[1].tokens = Some(17);
        run.attempts[1].ended = Some(30);
        run.roll_over();
        run.join_outcome(3);
        run.reserve("task", "b");
        assert_eq!(run.outcome_usage(3), (2, 1, 17, false));
        assert_eq!(run.outcome_usage(4), (0, 0, 0, false));
    }
    #[test]
    fn quota_recovers_on_reset_and_uses_more_restrictive_window() {
        let usage = json!({"weekly":{"resetsAtMs":1000,"usedPercent":92},"window":{"resetsAtMs":100,"usedPercent":100}});
        assert_eq!(provider_capacity(&usage, 99), 0);
        assert_eq!(provider_capacity(&usage, 100), 1);
        assert_eq!(provider_capacity(&usage, 1000), 4);
    }
    #[tokio::test]
    async fn parallelism_requires_disjoint_managed_roots() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let row = |path: std::path::PathBuf| json!({"managedWorkspaces":[{"path":path}]});
        let raw = Rows::from([
            ("a".into(), row(root.join("src/mission"))),
            ("b".into(), row(root.join("src"))),
            ("alias".into(), row(root.join("src/mission/../mission"))),
            ("missing".into(), row(root.join("missing-root"))),
            ("other".into(), row(root.join("../runtime-support"))),
        ]);
        let resolved = roots(&raw).await.unwrap();
        let ready = |id: &str| json!({"managedWorkspaces":resolved[id]});
        for id in ["b", "alias", "missing"] {
            assert!(!separate(&ready("a"), &ready(id)));
        }
        assert!(separate(&ready("a"), &ready("other")));
    }
    #[test]
    fn missing_task_releases_its_slot_without_inventing_usage() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let mut plan = Plan::default();
        plan.run.limits = Some(limits());
        plan.run.reserve("removed", "uncertain");
        assert!(reconcile(&db, &mut plan, &Rows::new())?);
        assert!(plan.run.attempts[0].ended.is_some());
        assert_eq!(plan.run.attempts[0].tokens, None);
        assert!(!reconcile(&db, &mut plan, &Rows::new())?);
        Ok(())
    }
    #[test]
    fn permission_changes_and_expired_leases_stop_admission() {
        let project = Uuid::new_v4().to_string();
        let run = Run {
            id: "run".into(),
            ..Run::default()
        };
        let mut rows = Rows::from([(
            "s".into(),
            json!({"state":{"permissions":{"current":true,"key":"initial"}}}),
        )]);
        ARMED.lock().unwrap().insert(
            project.clone(),
            Lease {
                id: run.id.clone(),
                permissions: BTreeMap::from([("s".into(), "initial".into())]),
                heartbeat: Instant::now(),
                idle: None,
            },
        );
        assert!(access_current(&project, &run, &rows));
        rows.get_mut("s").unwrap()["state"]["permissions"]["key"] = json!("changed");
        assert!(!access_current(&project, &run, &rows));
        ARMED.lock().unwrap().get_mut(&project).unwrap().heartbeat -= Duration::from_secs(46);
        assert!(!run.armed(&project));
        ARMED.lock().unwrap().remove(&project);
    }
    #[test]
    fn saved_run_cannot_authorise_a_restart_or_stale_action() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let project = Uuid::new_v4().to_string();
        let task = Uuid::new_v4().to_string();
        db.put(
            "presentation",
            &format!("project:{project}"),
            &json!({"revision":1}),
        )?;
        save(
            &db,
            &project,
            &json!({"revision":0,"goal":"Goal","tasks":[{"title":"One","brief":"Brief","criteria":"Proof","dependsOn":[],"sessionId":null,"id":task}]}),
        )?;
        let start = json!({"revision":1,"action":"start","limits":limits()});
        let receipt = control(&db, &project, &start)?;
        assert!(control(&db, &project, &start).is_err());
        let run = load(&db, &project)?.0.run;
        assert!(run.armed(&project));
        assert!(control(&db, &project, &json!({"revision":2,"action":"resume"})).is_err());
        ARMED.lock().unwrap().remove(&project);
        assert_eq!(advance(&db, &project, &receipt)?["stop"], true);
        control(&db, &project, &json!({"revision":2,"action":"resume"}))?;
        assert_eq!(advance(&db, &project, &receipt)?["stop"], true);
        assert!(
            control(
                &db,
                &project,
                &json!({"revision":2,"action":"pause","runId":receipt["runId"]})
            )
            .is_err()
        );
        let current = load(&db, &project)?.0.run.id;
        control(
            &db,
            &project,
            &json!({"revision":2,"action":"pause","runId":current}),
        )?;
        assert!(!load(&db, &project)?.0.run.armed(&project));
        Ok(())
    }

    #[test]
    fn full_graph_idle_ticks_are_read_only_and_stale_proofs_hold_only_their_task() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let project = Uuid::new_v4().to_string();
        db.put(
            "presentation",
            &format!("project:{project}"),
            &json!({"revision":1}),
        )?;
        let tasks: Vec<_> = (0..MAX_TASKS).map(|_|json!({"title":"Work","brief":"x".repeat(2400),"criteria":"x".repeat(1200),"dependsOn":[],"sessionId":null,"id":Uuid::new_v4().to_string()})).collect();
        save(
            &db,
            &project,
            &json!({"revision":0,"goal":"Example","tasks":tasks}),
        )?;
        let start = control(
            &db,
            &project,
            &json!({"action":"start","revision":1,"limits":limits()}),
        )?;
        let before = db.version();
        let clock = Instant::now();
        for _ in 0..1000 {
            let tick = advance(&db, &project, &start)?;
            assert_eq!(tick["stop"], false);
            assert!(tick.get("launch").is_none());
        }
        eprintln!("12-task idle, 1000 checks: {:?}", clock.elapsed());
        assert_eq!(before, db.version());
        let failed_request = json!({"projectId":project,"taskId":tasks[0]["id"],"revision":2,"runId":start["runId"],"requestId":"unreserved"});
        hold_stale(&db, &project, &failed_request)?;
        assert_eq!(failed(&db, &failed_request)?["changed"], true);
        let run = load(&db, &project)?.0.run;
        assert!(run.armed(&project));
        assert_eq!(run.holds.len(), 1);
        assert!(run.holds.contains(tasks[0]["id"].as_str().unwrap()));
        failed(&db, &json!({"projectId":project,"runId":run.id}))?;
        assert!(!run.armed(&project));
        Ok(())
    }

    #[test]
    fn delayed_usage_blocks_dispatch_and_does_not_change_the_plan_revision() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let project = Uuid::new_v4().to_string();
        let session = Uuid::new_v4().to_string();
        let task = Uuid::new_v4().to_string();
        let mut row = json!({"id":session,"projectContext":{"id":project},"lifecycle":"connected",
            "state":{"current":true,"permissions":{"current":true,"key":"one"},"turns":[] }});
        db.put("sessions", &session, &row)?;
        db.put(
            "presentation",
            &format!("project:{project}"),
            &json!({"revision":1}),
        )?;
        let tasks = [&task, &Uuid::new_v4().to_string()].map(|id|json!({"id":id,"sessionId":session,"title":"Example","brief":"Test","criteria":"Complete","dependsOn":[]}));
        save(
            &db,
            &project,
            &json!({"revision":0,"tasks":tasks,"goal":"Example"}),
        )?;
        let params = json!({"revision":1,"action":"start","limits":limits(),"permissions":{(session.clone()):"one"}});
        let start = control(&db, &project, &params)?;
        let (mut plan, saved) = load(&db, &project)?;
        let rows = load_rows(&db, &project, &plan)?;
        for params in [
            json!({}),
            json!({"runId":null}),
            json!({"runId":start["runId"],"guided":true}),
        ] {
            assert!(
                admit(&plan, &project, &saved, &params, &rows, 0)
                    .unwrap_err()
                    .to_string()
                    .contains("authority")
            );
        }
        let mut rejected = plan.clone();
        rejected.run.holds.insert(task.clone());
        let manual = json!({"returnToManual":true});
        rejected.run.manual_correction(&manual)?;
        assert!(admit(&rejected, &project, &saved, &manual, &rows, 0).is_err());
        assert!(plan.run.armed(&project));
        plan.run.reserve(&task, "start");
        plan.tasks[0].launch = Some(Launch {
            request_id: "start".into(),
            text: "Example".into(),
            upstream: BTreeMap::new(),
        });
        store(&db, &project, &mut plan)?;
        db.put(
            "commands",
            "start",
            &json!({"result":{"turnId":"native"},"status":"applied"}),
        )?;
        row["state"]["turns"] = json!([{"turnId":"native","terminal":"completed"}]);
        db.put("sessions", &session, &row)?;
        let waiting = advance(&db, &project, &start)?;
        assert_eq!(waiting["revision"], 3);
        assert_eq!(waiting["stop"], false);
        assert!(waiting["launch"].is_null());
        assert_eq!(
            waiting["telemetry"]["run"]["attempts"][0]["state"],
            "completed"
        );
        let plan = load(&db, &project)?.0;
        let rows = load_rows(&db, &project, &plan)?;
        assert_eq!(plan.run.attempts[0].state, "completed");
        assert!(admit(&plan, &project, &saved, &start, &rows, 1).is_err());
        row["state"]["tokens"] = json!({"byTurn":{"native":{"totalTokens":50}}});
        db.put("sessions", &session, &row)?;
        let mut late = plan.clone();
        let mut late_rows = Rows::from([(session.clone(), row.clone())]);
        reconcile(&db, &mut late, &late_rows)?;
        assert_eq!(late.run.usage(), 50);
        db.put("commands","instruction",&json!({"sessionId":session,"operation":"steer","commandId":"follow","params":{"turnId":"native"}}))?;
        let snapshot = late_rows.get_mut(&session).unwrap();
        snapshot["state"]["turns"]
            .as_array_mut()
            .unwrap()
            .push(json!({"turnId":"new","commandId":"follow"}));
        reconcile(&db, &mut late, &late_rows)?;
        assert_eq!(late.run.attempts[0].state, "running");
        assert_eq!(late.run.attempts[0].ended, None);
        assert_eq!(late.run.usage(), 50);
        assert!(late.run.attempts[0].partial);
        let snapshot = late_rows.get_mut(&session).unwrap();
        snapshot["state"]["turns"][1]["terminal"] = json!("completed");
        snapshot["state"]["tokens"]["byTurn"]["new"] = json!({"totalTokens":10});
        reconcile(&db, &mut late, &late_rows)?;
        assert_eq!(late.run.usage(), 60);
        assert!(late.run.attempts[0].ended.is_some());
        let result = advance(&db, &project, &start)?;
        assert_eq!(result, json!({"revision":4,"stop":true}));
        let run = load(&db, &project)?.0.run;
        assert_eq!(run.reason, "Token limit reached");
        assert_eq!(run.usage(), 50);
        assert!(!run.armed(&project));
        Ok(())
    }
}
