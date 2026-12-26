//! One local coordination plan. Only gates and aggregate counters cross project boundaries.
//! Never copy another project's brief, evidence text, permissions or transcript into a launch.
use super::*;

// Only definite pre-reservation contention may return a retryable receipt.
#[derive(Debug)]
pub(crate) struct AtCapacity;
impl std::fmt::Display for AtCapacity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Shared mission slots are full")
    }
}
impl std::error::Error for AtCapacity {}

const KEY: &str = "workspace-outcome";
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Member {
    project: String,
    revision: u64,
    after: Vec<String>,
}
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Outcome {
    revision: u64,
    title: String,
    members: Vec<Member>,
    parallel: usize,
    launches: usize,
    tokens: u64,
}
#[derive(Default, Serialize)]
struct Meter {
    active: usize,
    launches: usize,
    tokens: u64,
    unknown: bool,
}
fn get(db: &Db) -> Result<Outcome> {
    Ok(db
        .get("presentation", KEY)?
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or_else(|| Outcome {
            revision: 0,
            title: String::new(),
            members: vec![],
            parallel: 1,
            launches: 12,
            tokens: 100000,
        }))
}
pub(crate) fn check_link(db: &Db, revision: &Value, project: &Value) -> Result<()> {
    let plan = get(db)?;
    ensure!(
        revision.as_u64() == Some(plan.revision)
            && plan
                .members
                .iter()
                .any(|m| project["id"] == m.project && project["revision"] == m.revision),
        "Linked projects changed. Review the project selection."
    );
    Ok(())
}
impl Outcome {
    fn includes(&self, id: &str) -> bool {
        self.members.iter().any(|m| m.project == id)
    }
    fn prerequisites(&self, id: &str) -> Result<BTreeSet<String>> {
        let mut ids = BTreeSet::new();
        let mut stack = vec![id];
        while let Some(next) = stack.pop() {
            let node = self
                .members
                .iter()
                .find(|m| m.project == next)
                .context("Select all dependencies")?;
            for parent in &node.after {
                ensure!(
                    parent != id,
                    "Projects cannot depend on each other in a cycle"
                );
                if ids.insert(parent.clone()) {
                    stack.push(parent);
                }
            }
        }
        Ok(ids)
    }
    fn validate(&self, db: &Db) -> Result<()> {
        ensure!(
            (2..=6).contains(&self.members.len()),
            "Choose two to six projects"
        );
        ensure!(
            (1..=4).contains(&self.parallel)
                && (1..=96).contains(&self.launches)
                && (1..=100_000_000).contains(&self.tokens),
            "Choose valid shared limits"
        );
        let mut seen = BTreeSet::new();
        let mut roots: Vec<(String, std::path::PathBuf)> = Vec::new();
        for member in &self.members {
            uuid(&json!(member.project))?;
            ensure!(
                seen.insert(&member.project)
                    && member.after.len() < self.members.len()
                    && member.after.iter().collect::<BTreeSet<_>>().len() == member.after.len(),
                "Choose distinct projects and dependencies"
            );
            self.prerequisites(&member.project)?;
            self.current(db, member)?;
            if self.parallel > 1 {
                let (_, saved) = load(db, &member.project)?;
                for root in crate::projects::roots(&saved)? {
                    let path = std::path::PathBuf::from(
                        root.to_str().context("Unsupported folder")?.to_lowercase(),
                    );
                    ensure!(
                        !roots.iter().any(|(id, p)| id != &member.project
                            && (p.starts_with(&path) || path.starts_with(p))),
                        "Projects share a folder. Choose one task at a time."
                    );
                    roots.push((member.project.clone(), path));
                }
            }
        }
        Ok(())
    }
    fn current(&self, db: &Db, member: &Member) -> Result<Plan> {
        let (plan, saved) = load(db, &member.project)?;
        ensure!(
            saved["revision"] == member.revision,
            "A project changed. Review the shared outcome."
        );
        Ok(plan)
    }
    fn usage(&self, db: &Db) -> Result<Meter> {
        self.inspect(db, None)
    }
    fn inspect(&self, db: &Db, mut trace: Option<&mut Vec<Value>>) -> Result<Meter> {
        let mut meter = Meter::default();
        for member in &self.members {
            let mut plan = self.current(db, member)?;
            if let Some(trace) = &mut trace {
                // Return identifiers only. Recorded evidence may be stale, so it never
                // grants launch authority. verify() checks content at dispatch time.
                let receipts = plan
                    .tasks
                    .iter()
                    .filter_map(|task| task.evidence.as_ref().map(|e| &e.acceptance_id))
                    .collect::<Vec<_>>();
                trace.push(json!({"project":member.project,"tasks":plan.tasks.len(),"receipts":receipts,"dependants":self.members.iter().filter(|target| self.prerequisites(&target.project).is_ok_and(|ids|ids.contains(&member.project))).map(|target|&target.project).collect::<Vec<_>>()}));
            }
            // Paused siblings have no desktop timer to settle their receipts. Read the
            // journal before charging their slot, without granting or resuming a lease.
            let usage = plan.run.outcome_usage(self.revision);
            let (starts, active, tokens, unknown) = if usage.1 > 0 || usage.3 {
                let rows = load_rows(db, &member.project, &plan)?;
                autonomy::reconcile(db, &mut plan, &rows)?;
                plan.run.outcome_usage(self.revision)
            } else {
                usage
            };
            meter.launches = meter.launches.saturating_add(starts);
            meter.active += active;
            meter.tokens = meter.tokens.saturating_add(tokens);
            meter.unknown |= unknown;
        }
        Ok(meter)
    }
    fn check(&self, db: &Db) -> Result<()> {
        let meter = self.usage(db)?;
        ensure!(!meter.unknown, "Waiting for confirmed Muse usage");
        ensure!(meter.active < self.parallel, AtCapacity);
        ensure!(meter.launches < self.launches, "Shared start limit reached");
        ensure!(meter.tokens < self.tokens, "Shared token limit reached");
        Ok(())
    }
}
pub(crate) fn handle(db: &Db, p: &Value) -> Result<Value> {
    let prior = get(db)?;
    let action = p["action"].as_str().context("Choose an outcome action")?;
    let next = if action == "read" {
        prior
    } else {
        ensure!(
            p["revision"] == prior.revision,
            "The outcome changed. Reload it first."
        );
        ensure!(p["confirm"] == true, "Confirm the shared budget reset");
        let revision = prior
            .revision
            .checked_add(1)
            .context("Outcome revision exhausted")?;
        let mut next = prior.clone();
        next.revision = revision;
        if action == "clear" {
            next.members.clear();
            next.title.clear();
        } else {
            ensure!(action == "save", "Unknown outcome action");
            next = serde_json::from_value(p["outcome"].clone())?;
            next.revision = revision;
            next.title = required(&json!(next.title), 160, "Outcome")?;
            next.validate(db)?;
        }
        // Changing a dependency or resetting metering cannot retroactively authorise a live run.
        for project in prior
            .members
            .iter()
            .chain(&next.members)
            .map(|m| &m.project)
            .collect::<BTreeSet<_>>()
        {
            if let Some(raw) = db.get("presentation", &format!("mission:{project}"))? {
                let mut plan: Plan = serde_json::from_value(raw)?;
                let rows = load_rows(db, project, &plan)?;
                autonomy::reconcile(db, &mut plan, &rows)?;
                ensure!(
                    plan.run.outcome_idle(project),
                    "Pause linked missions and wait for outstanding tasks first"
                );
            }
        }
        db.put("presentation", KEY, &serde_json::to_value(&next)?)?;
        next
    };
    let mut trace = Vec::new();
    let meter = next.inspect(db, Some(&mut trace)).ok();
    if meter.is_none() {
        trace.clear();
    }
    Ok(json!({"outcome":next,"usage":meter,"trace":trace}))
}

pub(super) struct Gate {
    revision: u64,
    parents: BTreeMap<String, u64>,
}
pub(super) async fn verify(db: &SharedDb, project: &str) -> Result<Gate> {
    let outcome = get(&db.lock().unwrap())?;
    let mut gate = Gate {
        revision: outcome.revision,
        parents: BTreeMap::new(),
    };
    if outcome.includes(project) {
        outcome.check(&db.lock().unwrap())?;
        for id in outcome.prerequisites(project)? {
            let (plan, rows) = {
                let guard = db.lock().unwrap();
                let (plan, _) = load(&guard, &id)?;
                let rows = load_rows(&guard, &id, &plan)?;
                (plan, rows)
            };
            ensure!(
                !plan.tasks.is_empty()
                    && ready_proofs(db, &plan, &rows).await.len() == plan.tasks.len(),
                "A prerequisite mission still needs verified acceptance"
            );
            gate.parents.insert(id, plan.revision);
        }
    }
    Ok(gate)
}
pub(super) fn admit(
    db: &Db,
    gate: Gate,
    project: &str,
    params: &Value,
    run: &mut autonomy::Run,
) -> Result<()> {
    let outcome = get(db)?;
    ensure!(gate.revision == outcome.revision, "Shared outcome changed");
    if !outcome.includes(project) {
        return Ok(());
    }
    ensure!(
        params["runId"].is_string(),
        "Start or resume the linked mission with limits first"
    );
    for (id, revision) in gate.parents {
        let (plan, _) = load(db, &id)?;
        ensure!(
            plan.revision == revision && {
                let rows = load_rows(db, &id, &plan)?;
                plan.tasks.iter().all(|t| {
                    t.spec
                        .session_id
                        .as_ref()
                        .and_then(|s| rows.get(s))
                        .is_some_and(|row| row["state"]["activeTurnId"].is_null())
                })
            },
            "A prerequisite changed"
        );
    }
    outcome.check(db)?;
    run.join_outcome(outcome.revision);
    Ok(())
}

// Cheap scheduler check. Content and lease verification remain mandatory at launch.
pub(super) fn status(db: &Db, project: &str) -> Result<Value> {
    let outcome = get(db)?;
    if !outcome.includes(project) {
        return Ok(Value::Null);
    }
    Ok(json!({"title":outcome.title,"waiting":waiting(db,project)?}))
}

pub(super) fn waiting(db: &Db, project: &str) -> Result<Option<String>> {
    let outcome = get(db)?;
    if !outcome.includes(project) {
        return Ok(None);
    }
    if let Err(e) = outcome.check(db) {
        return Ok(Some(e.to_string()));
    }
    for parent in outcome.prerequisites(project)? {
        let (plan, _) = load(db, &parent)?;
        if plan.tasks.is_empty() || plan.tasks.iter().any(|task| task.evidence.is_none()) {
            return Ok(Some(
                "Waiting for a prerequisite mission to be accepted".into(),
            ));
        }
    }
    Ok(None)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    fn fixture() -> Result<(SharedDb, Value, Vec<String>)> {
        let db = Db::open(Path::new(":memory:"))?;
        let ids = (0..3)
            .map(|_| uuid::Uuid::new_v4().to_string())
            .collect::<Vec<_>>();
        for id in &ids {
            db.put(
                "presentation",
                &format!("project:{id}"),
                &json!({"id":id,"revision":1}),
            )?;
        }
        let data = json!({"action":"save","revision":0,"confirm":true,"outcome":{"revision":0,"title":"Account update","members":ids.iter().map(|id|json!({"project":id,"revision":1,"after":[]})).collect::<Vec<_>>(),"parallel":1,"launches":3,"tokens":100}});
        Ok((Arc::new(Mutex::new(db)), data, ids))
    }
    #[tokio::test]
    async fn cycles_waiting_and_removed_project_recovery() -> Result<()> {
        let (db, mut p, ids) = fixture()?;
        p["outcome"]["members"][0]["after"] = json!([ids[1]]);
        p["outcome"]["members"][1]["after"] = json!([ids[2]]);
        p["outcome"]["members"][2]["after"] = json!([ids[0]]);
        assert!(handle(&db.lock().unwrap(), &p).is_err());
        p["outcome"]["members"][2]["after"] = json!([]);
        handle(&db.lock().unwrap(), &p)?;
        assert!(handle(&db.lock().unwrap(), &p).is_err());
        assert!(waiting(&db.lock().unwrap(), &ids[0])?.is_some());
        let view = handle(&db.lock().unwrap(), &json!({"action":"read"}))?;
        assert_eq!(view["trace"][2]["dependants"], json!([ids[0], ids[1]]));
        assert!(verify(&db, &ids[0]).await.is_err());
        let gate = verify(&db, &ids[2]).await?;
        db.lock().unwrap().0.execute(
            "DELETE FROM presentation WHERE id=?1",
            [format!("project:{}", ids[0])],
        )?;
        assert!(verify(&db, &ids[2]).await.is_err());
        handle(
            &db.lock().unwrap(),
            &json!({"revision":1,"confirm":true,"action":"clear"}),
        )?;
        assert!(
            admit(
                &db.lock().unwrap(),
                gate,
                &ids[2],
                &json!({"runId":"r"}),
                &mut autonomy::Run::default()
            )
            .is_err()
        );
        assert!(waiting(&db.lock().unwrap(), &ids[2])?.is_none());
        Ok(())
    }
    #[tokio::test]
    async fn simultaneous_candidates_recheck_shared_limits() -> Result<()> {
        let (db, p, ids) = fixture()?;
        handle(&db.lock().unwrap(), &p)?;
        let first = verify(&db, &ids[0]).await?;
        let second = verify(&db, &ids[1]).await?;
        let db = db.lock().unwrap();
        let mut plan = Plan::default();
        let action = json!({"runId":"r"});
        admit(&db, first, &ids[0], &action, &mut plan.run)?;
        let mut value = serde_json::to_value(plan)?;
        value["run"]["attempts"] =
            json!([{"taskId":"task","requestId":"request","state":"running","started":1}]);
        let key = format!("mission:{}", ids[0]);
        value["tasks"] = json!([{"spec":{"id":"task","title":"Task","brief":"Brief","criteria":"Done","sessionId":"session","dependsOn":[]},"launch":{"requestId":"request","text":"Test","upstream":{}}}]);
        db.put(
            "sessions",
            "session",
            &json!({"id":"session","projectContext":{"id":ids[0]},"state":{"turns":[]}}),
        )?;
        db.put("presentation", &key, &value)?;
        // A live slot is a definite wait. A missing link must instead hold for usage.
        let mut blocked = autonomy::Run::default();
        let error = admit(&db, second, &ids[1], &action, &mut blocked).unwrap_err();
        assert!(error.is::<AtCapacity>());
        assert_eq!(blocked, autonomy::Run::default());
        db.put(
            "commands",
            "request",
            &json!({"status":"applied","result":{"turnId":"turn"}}),
        )?;
        db.put("sessions","session",&json!({"id":"session","projectContext":{"id":ids[0]},"state":{"turns":[{"turnId":"turn","terminal":"completed"}],"tokens":{"byTurn":{"turn":{"totalTokens":82}}}}}))?;
        let meter = get(&db)?.usage(&db)?;
        assert_eq!((meter.active, meter.tokens, meter.unknown), (0, 82, false));
        assert!(waiting(&db, &ids[1])?.is_none());
        value["tasks"] = json!([]);
        let check = |v: &Value| -> Result<Option<String>> {
            db.put("presentation", &key, v)?;
            waiting(&db, &ids[1])
        };
        value["run"]["attempts"][0]["ended"] = json!(2);
        assert!(check(&value)?.unwrap().contains("usage"));
        value["run"]["attempts"][0]["tokens"] = json!(100);
        assert!(check(&value)?.unwrap().contains("token limit"));
        value["run"]["attempts"][0]["tokens"] = json!(99);
        assert!(check(&value)?.is_none());
        let mut outcome = get(&db)?;
        outcome.launches = 1;
        db.put("presentation", KEY, &serde_json::to_value(outcome)?)?;
        assert!(check(&value)?.unwrap().contains("start limit"));
        Ok(())
    }
}
