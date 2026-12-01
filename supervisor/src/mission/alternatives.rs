//! An explicit, two-approach decision. Git, the turn journal and the check runner supply evidence.
use super::{
    Evidence, Launch, Plan, load, load_rows, ready_proofs, required, store, task, turn, uuid,
    verify_revision,
};
use crate::{base_update as git, db::Db, worker::SharedDb, workspace};
use anyhow::{Context, Result, ensure};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use tokio::sync::Semaphore;

static COMPARISONS: Semaphore = Semaphore::const_new(2);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Exploration {
    folder_id: String,
    source: String,
    base: String,
    criteria: String,
    command: String,
    criteria_id: String,
    approaches: [Approach; 2],
    choice: Option<Choice>,
    #[serde(default)]
    closed: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Approach {
    name: String,
    brief: String,
    start_id: String,
    launch: Option<Launch>,
    review: Option<ReviewNote>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct ReviewNote {
    head: String,
    note: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    approach: usize,
    reason: String,
    evidence: [Option<Proof>; 2],
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Proof {
    head: String,
    fingerprint: String,
    turn_id: String,
    check_id: String,
    outcome: String,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn repo(saved: &Value) -> Result<(&str, &str)> {
    let folders = saved["folders"]
        .as_array()
        .context("Project folders missing")?;
    ensure!(
        folders.len() == 1,
        "Explore alternatives is available in single-repository projects"
    );
    Ok((
        uuid(&folders[0]["id"])?,
        folders[0]["path"]
            .as_str()
            .context("Project folder missing")?,
    ))
}

fn get<'a>(plan: &'a Plan, params: &Value) -> Result<(&'a str, &'a Exploration)> {
    let task_id = &plan.tasks[task(plan, params)?].spec.id;
    Ok((
        task_id,
        plan.alternatives
            .get(task_id)
            .context("Create the exploration first")?,
    ))
}

fn side(params: &Value) -> Result<usize> {
    match params["approach"].as_u64() {
        Some(0) => Ok(0),
        Some(1) => Ok(1),
        _ => anyhow::bail!("Choose an approach"),
    }
}

fn candidate(db: &Db, project: &str, approach: &Approach) -> Result<Option<(Value, Value)>> {
    let Some(start) = db.get("commands", &approach.start_id)? else {
        return Ok(None);
    };
    if start["operation"] != "start"
        || (start["compacted"] != true
            && start["params"]["missionAlternative"] != approach.start_id)
    {
        return Ok(Some((start, Value::Null)));
    }
    let row = db
        .get("sessions", start["sessionId"].as_str().unwrap_or_default())?
        .filter(|r| {
            r["projectContext"]["id"] == project && r["missionAlternative"] == approach.start_id
        })
        .unwrap_or(Value::Null);
    Ok(Some((start, row)))
}

fn candidate_row(db: &Db, project: &str, approach: &Approach, params: &Value) -> Result<Value> {
    let (_, row) = candidate(db, project, approach)?.context("Start this approach first")?;
    ensure!(
        row["id"].is_string()
            && row["id"] == params["sessionId"]
            && row["workspaceDiscarded"] != true,
        "The approach session is unavailable"
    );
    Ok(row)
}

async fn create(db: &SharedDb, project: &str, params: &Value) -> Result<Value> {
    let (plan, saved) = load(&db.lock().unwrap(), project)?;
    verify_revision(&plan, params)?;
    let owner = &plan.tasks[task(&plan, params)?];
    ensure!(
        owner.launch.is_none(),
        "Explore alternatives before starting the mission task"
    );
    ensure!(
        !plan.alternatives.contains_key(&owner.spec.id),
        "This task already has an exploration"
    );
    let (folder, source) = repo(&saved)?;
    workspace::check_roots(
        saved["folders"]
            .as_array()
            .context("Project folders missing")?,
    )
    .await?;
    let base = git::read(
        Path::new(source),
        &["rev-parse", "--verify", "HEAD^{commit}"],
    )
    .await?;
    let format = |index: usize| -> Result<Approach> {
        let entry = &params["approaches"][index];
        Ok(Approach {
            name: crate::session_names::validate(Some(&json!(required(
                &entry["name"],
                64,
                "Approach name"
            )?)))?,
            brief: required(&entry["brief"], 1600, "Approach brief")?,
            start_id: new_id(),
            launch: None,
            review: None,
        })
    };
    ensure!(
        params["approaches"]
            .as_array()
            .is_some_and(|a| a.len() == 2),
        "Define two approaches"
    );
    let approaches = [format(0)?, format(1)?];
    ensure!(
        approaches[0].name.to_lowercase() != approaches[1].name.to_lowercase(),
        "Give the approaches different names"
    );
    let exploration = Exploration {
        folder_id: folder.into(),
        source: source.into(),
        base: base.trim().into(),
        criteria: required(&params["criteria"], 1200, "Shared criteria")?,
        command: required(&params["command"], 800, "Shared check command")?,
        criteria_id: new_id(),
        approaches,
        choice: None,
        closed: false,
    };
    let guard = db.lock().unwrap();
    let (mut latest, project_row) = load(&guard, project)?;
    verify_revision(&latest, params)?;
    ensure!(
        repo(&project_row)? == (folder, source),
        "Project folder changed"
    );
    latest
        .alternatives
        .insert(owner.spec.id.clone(), exploration);
    store(&guard, project, &mut latest)?;
    Ok(json!({"revision": latest.revision}))
}

/// Convert an explicit start into the ordinary start request. The client supplies no Git ref.
pub(crate) fn prepare_start(db: &Db, params: &Value, id: &str) -> Result<(Value, String)> {
    let project = uuid(&params["projectId"])?;
    let (plan, saved) = load(db, project)?;
    let (_, exploration) = get(&plan, params)?;
    let side = &exploration.approaches[side(params)?];
    ensure!(side.start_id == id, "Refresh before starting this approach");
    if let Some(prior) = db.get("commands", id)? {
        ensure!(
            prior["operation"] == "start" && prior["params"]["missionAlternative"] == id,
            "Start identity already used"
        );
        return Ok((prior["params"].clone(), exploration.base.clone()));
    }
    ensure!(exploration.open(), "This exploration is closed");
    ensure!(
        repo(&saved)? == (exploration.folder_id.as_str(), exploration.source.as_str()),
        "Restore the project folder before starting this approach"
    );
    Ok((
        json!({
            "projectId":project, "projectRevision":saved["revision"], "isolated":true,
            "name":side.name, "permissionProfile":":ask-me", "missionAlternative":id
        }),
        exploration.base.clone(),
    ))
}

async fn current_upstream(
    db: &SharedDb,
    project: &str,
    plan: &Plan,
    index: usize,
) -> Result<Option<BTreeMap<String, String>>> {
    let dependencies = &plan.tasks[index].spec.depends_on;
    if dependencies.is_empty() {
        return Ok(Some(BTreeMap::new()));
    }
    let rows = load_rows(&db.lock().unwrap(), project, plan)?;
    let facts = ready_proofs(db, plan, &rows).await;
    Ok(dependencies
        .iter()
        .map(|id| Some((id.clone(), facts.get(id)?.clone())))
        .collect())
}

pub(crate) async fn prepare_launch(db: &SharedDb, params: &Value, id: &str) -> Result<Value> {
    let project = uuid(&params["projectId"])?;
    let index = side(params)?;
    let (plan, row) = {
        let guard = db.lock().unwrap();
        let (plan, _) = load(&guard, project)?;
        let (_, exploration) = get(&plan, params)?;
        let row = candidate_row(&guard, project, &exploration.approaches[index], params)?;
        (plan, row)
    };
    let (task_id, exploration) = get(&plan, params)?;
    let approach = &exploration.approaches[index];
    if let Some(launch) = &approach.launch {
        ensure!(
            launch.request_id == id && !launch.text.is_empty(),
            "This approach already started. Open its session to continue."
        );
        let recorded = db.lock().unwrap().get("commands", id)?.is_some();
        if !recorded {
            ensure!(exploration.open(), "This exploration is closed");
            let owner = task(&plan, params)?;
            ensure!(
                current_upstream(db, project, &plan, owner).await?.as_ref()
                    == Some(&launch.upstream),
                "Upstream evidence changed. Prepare a fresh Muse turn."
            );
            let (latest, _) = load(&db.lock().unwrap(), project)?;
            ensure!(
                latest.revision == plan.revision,
                "The mission changed. Refresh the comparison."
            );
        }
        return Ok(json!({"sessionId":row["id"], "text":launch.text}));
    }
    verify_revision(&plan, params)?;
    ensure!(exploration.open(), "This exploration is closed");
    workspace::idle(db, &row)?;
    let owner = task(&plan, params)?;
    let upstream = current_upstream(db, project, &plan, owner)
        .await?
        .context("Accept current upstream evidence first")?;
    let mut text = format!(
        "{}\n\nMission goal: {}\n\n{}\n\nExplore this approach: {}\n{}\n\nShared acceptance criteria:\n{}\n\nThe developer will run this shared check: {}",
        plan.tasks[owner].spec.title,
        plan.goal,
        plan.tasks[owner].spec.brief,
        approach.name,
        approach.brief,
        exploration.criteria,
        exploration.command
    );
    super::append_upstream(
        db,
        &plan,
        &plan.tasks[owner].spec.depends_on,
        &upstream,
        &mut text,
    )
    .await?;
    ensure!(
        text.len() <= 40_000,
        "The approach brief and upstream evidence exceed 40,000 bytes"
    );
    let guard = db.lock().unwrap();
    let (mut latest, _) = load(&guard, project)?;
    verify_revision(&latest, params)?;
    ensure!(
        guard.get("commands", id)?.is_none(),
        "Request identity was already used"
    );
    latest
        .alternatives
        .get_mut(task_id)
        .context("Exploration missing")?
        .approaches[index]
        .launch = Some(Launch {
        request_id: id.into(),
        text: text.clone(),
        upstream,
    });
    store(&guard, project, &mut latest)?;
    Ok(json!({"sessionId":row["id"], "text":text}))
}

fn latest_check(db: &Db, session: &str, criteria_id: &str) -> Result<Option<Value>> {
    let raw: Option<String> =
        db.0.query_row(
            "SELECT value FROM commands
         WHERE json_extract(value,'$.operation')='workspace/run'
           AND json_extract(value,'$.sessionId')=?1
           AND json_extract(value,'$.params.missionAlternativeCheck')=?2
         ORDER BY rowid DESC LIMIT 1",
            [session, criteria_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw.map(|r| serde_json::from_str(&r)).transpose()?)
}

pub(crate) async fn prepare_check(db: &SharedDb, params: &Value, id: &str) -> Result<Value> {
    let project = uuid(&params["projectId"])?;
    let (plan, row, prior) = {
        let guard = db.lock().unwrap();
        let (plan, _) = load(&guard, project)?;
        let (_, exploration) = get(&plan, params)?;
        let approach = &exploration.approaches[side(params)?];
        let row = candidate_row(&guard, project, approach, params)?;
        let prior = guard.get("commands", id)?;
        (plan, row, prior)
    };
    let (_, exploration) = get(&plan, params)?;
    let approach = &exploration.approaches[side(params)?];
    let launch = approach
        .launch
        .as_ref()
        .context("Run this approach first")?;
    let key = check_key(exploration, launch);
    let wire = json!({"sessionId":row["id"],"command":exploration.command,"missionAlternativeCheck":key, "missionAlternativeHead":params["head"]});
    if let Some(prior) = prior {
        crate::db::same_request(&prior, "workspace/run", &wire)?;
        return Ok(wire);
    }
    ensure!(exploration.open(), "This exploration is closed");
    ensure!(
        params["criteriaId"] == exploration.criteria_id,
        "Shared criteria changed. Review the current check."
    );
    workspace::local_idle(db, &row)?;
    let observed = turn(&db.lock().unwrap(), &row, launch)?.1;
    ensure!(
        observed.is_some_and(|t| t["terminal"] == "completed"),
        "Wait for this Muse turn to complete before checking"
    );
    ensure!(
        current_upstream(db, project, &plan, task(&plan, params)?)
            .await?
            .as_ref()
            == Some(&launch.upstream),
        "Upstream evidence changed. Prepare a fresh Muse turn."
    );
    let (head, _) = tree(exploration, &row).await?;
    ensure!(
        params["head"] == head,
        "The approach changed. Compare the current commit before running its check."
    );
    Ok(wire)
}

fn check_key(exploration: &Exploration, launch: &Launch) -> String {
    format!("{}:{}", exploration.criteria_id, launch.request_id)
}

async fn tree(exploration: &Exploration, row: &Value) -> Result<(String, String)> {
    workspace::check_trusted_root(row)?;
    ensure!(
        row["managedWorkspace"]["base"] == exploration.base,
        "The approach does not share this baseline"
    );
    let root = Path::new(
        row["workspace"]
            .as_str()
            .context("Approach worktree missing")?,
    );
    git::clean(root)
        .await
        .context("Commit the approach changes before comparing")?;
    let head = git::branch_head(root, row).await?;
    ensure!(
        head != exploration.base,
        "Commit the approach changes first"
    );
    git::read(
        root,
        &["merge-base", "--is-ancestor", &exploration.base, &head],
    )
    .await
    .context("The approach no longer descends from the shared baseline")?;
    let fingerprint = workspace::content_fingerprint(root).await?;
    ensure!(
        git::branch_head(root, row).await? == head,
        "The approach moved while reading it"
    );
    Ok((head, fingerprint))
}

async fn observed(
    db: &SharedDb,
    project: &str,
    exploration: &Exploration,
    approach: &Approach,
    upstream_current: bool,
) -> Result<Value> {
    let (mut result, row, check) = {
        let guard = db.lock().unwrap();
        let mut result = json!({"name":approach.name,"brief":approach.brief,"startId":approach.start_id,"state":"unstarted"});
        let Some((start, row)) = candidate(&guard, project, approach)? else {
            return Ok(result);
        };
        result["state"] = json!("unavailable");
        result["sessionId"] = row["id"].clone();
        if row.is_null() || row["lifecycle"] == "archived" || row["workspaceDiscarded"] == true {
            return Ok(result);
        }
        if start["status"] != "applied" && row["state"]["current"] != true {
            return Ok(result);
        }
        let Some(launch) = &approach.launch else {
            result["state"] = json!(if row["state"]["current"] == true {
                "ready"
            } else {
                "unavailable"
            });
            return Ok(result);
        };
        let (command, observed) = turn(&guard, &row, launch)?;
        result["launchId"] = json!(launch.request_id);
        result["turnId"] = observed
            .as_ref()
            .map(|v| v["turnId"].clone())
            .unwrap_or(Value::Null);
        let terminal = observed.and_then(|v| v["terminal"].as_str().map(str::to_owned));
        let busy = !row["state"]["activeTurnId"].is_null();
        if command.is_none() || terminal.as_deref() != Some("completed") || busy {
            let waiting = ["userInputs", "approvals"]
                .iter()
                .any(|key| row["state"][*key].as_array().is_some_and(|a| !a.is_empty()));
            if waiting {
                let approval = row["state"]["approvals"]
                    .as_array()
                    .and_then(|items| items.first());
                let question = row["state"]["userInputs"]
                    .as_array()
                    .and_then(|items| items.first());
                if let Some(approval) = approval {
                    result["decision"] =
                        json!({"kind":"approval","id":approval["requested"]["approvalId"]});
                } else if let Some(question) = question {
                    result["decision"] = json!({"kind":"question","id":question["userInputId"]});
                }
            }
            result["state"] = json!(if waiting {
                "needsInput"
            } else if busy {
                "working"
            } else if command.is_none() {
                "ready"
            } else if terminal.is_some()
                || command
                    .is_some_and(|c| c["status"] == "rejected" || c["status"] == "outcomeUnknown")
            {
                "stopped"
            } else {
                "working"
            });
            return Ok(result);
        }
        if !upstream_current {
            result["state"] = json!("upstreamChanged");
            return Ok(result);
        }
        let check = latest_check(
            &guard,
            row["id"].as_str().context("Session missing")?,
            &check_key(exploration, launch),
        )?;
        (result, row, check)
    };
    if check.as_ref().is_some_and(|c| c["status"] == "running") {
        result["state"] = json!("checking");
        return Ok(result);
    }
    let (head, fingerprint) = match tree(exploration, &row).await {
        Ok(tree) => tree,
        Err(error) => {
            result["state"] = json!("prepareCommit");
            result["detail"] = json!(error.to_string());
            return Ok(result);
        }
    };
    result["head"] = json!(head);
    result["state"] = json!("checkRequired");
    if let Some(note) = &approach.review {
        result["review"] = json!({"note":note.note, "current":note.head == head});
    }
    let root = Path::new(row["workspace"].as_str().context("Worktree missing")?);
    let range = format!("{}..{head}", exploration.base);
    let range = range.as_str();
    let diff = |flag| async move {
        git::read(
            root,
            &["diff", "--no-ext-diff", "--no-textconv", flag, range, "--"],
        )
        .await
    };
    if let Ok(stat) = diff("--stat").await {
        result["stat"] = json!(stat.chars().take(2400).collect::<String>());
    }
    if let Ok(patch) = diff("--patch").await
        && patch.len() <= 28_000
    {
        result["diff"] = json!(patch);
    }
    if let Some(check) = check {
        let outcome = check["result"]["outcome"].as_str().unwrap_or("interrupted");
        let fresh = check["status"] == "applied"
            && check["result"]["contentUnchanged"] == true
            && check["params"]["missionAlternativeHead"] == head
            && check["result"]["endFingerprint"] == fingerprint;
        result["check"] = json!({"outcome":outcome,"current":fresh,"stdout":excerpt(&check["result"]["stdout"]),"stderr":excerpt(&check["result"]["stderr"])});
        let definitive = match check["result"]["exitCode"].as_i64() {
            Some(0) => outcome == "passed",
            Some(_) => outcome == "failed",
            None => false,
        };
        if fresh && definitive {
            result["state"] = json!(outcome);
            result["proof"] = serde_json::to_value(Proof {
                head,
                fingerprint,
                turn_id: result["turnId"]
                    .as_str()
                    .context("Completed turn missing")?
                    .into(),
                check_id: check["id"]
                    .as_str()
                    .context("Check identity missing")?
                    .into(),
                outcome: outcome.into(),
            })?;
        }
    }
    Ok(result)
}

fn excerpt(value: &Value) -> String {
    let text = value.as_str().unwrap_or_default();
    let mut chars = text.chars().rev().take(2500).collect::<Vec<_>>();
    chars.reverse();
    chars.into_iter().collect()
}

async fn comparison(
    db: &SharedDb,
    project: &str,
    plan: &Plan,
    owner: usize,
    exploration: &Exploration,
) -> Result<[Value; 2]> {
    let _permit = COMPARISONS
        .try_acquire()
        .context("A comparison is already being refreshed")?;
    let upstream =
        if exploration.open() && exploration.approaches.iter().any(|a| a.launch.is_some()) {
            current_upstream(db, project, plan, owner).await?
        } else {
            None
        };
    let current = |approach: &Approach| {
        !exploration.open()
            || approach
                .launch
                .as_ref()
                .is_none_or(|launch| upstream.as_ref() == Some(&launch.upstream))
    };
    let [left, right] = &exploration.approaches;
    let (left, right) = tokio::try_join!(
        observed(db, project, exploration, left, current(left)),
        observed(db, project, exploration, right, current(right))
    )?;
    Ok([left, right])
}

pub(crate) async fn read(db: &SharedDb, params: &Value) -> Result<Value> {
    let project = uuid(&params["projectId"])?;
    let (plan, saved) = load(&db.lock().unwrap(), project)?;
    let index = task(&plan, params)?;
    let owner = &plan.tasks[index];
    let Some(exploration) = plan.alternatives.get(&owner.spec.id) else {
        return Ok(json!({
            "revision":plan.revision, "available":owner.launch.is_none() && repo(&saved).is_ok(), "criteria":owner.spec.criteria
        }));
    };
    let approaches = comparison(db, project, &plan, index, exploration).await?;
    Ok(
        json!({"revision":plan.revision,"base":exploration.base,"criteria":exploration.criteria,
        "criteriaId":exploration.criteria_id,"command":exploration.command,"approaches":approaches,"choice":exploration.choice,"closed":exploration.closed}),
    )
}

pub(super) async fn handle(
    db: &SharedDb,
    op: &str,
    project: &str,
    params: &Value,
    id: &str,
) -> Result<Value> {
    if op == "mission/alternativeCreate" {
        return create(db, project, params).await;
    }
    let (plan, _) = load(&db.lock().unwrap(), project)?;
    verify_revision(&plan, params)?;
    let (task_id, exploration) = get(&plan, params)?;
    ensure!(exploration.open(), "This exploration is closed");
    let mut changed = exploration.clone();
    let mut adoption = None;
    match op {
        "mission/alternativeClose" => {
            changed.closed = true;
        }
        "mission/alternativeRerun" => {
            let index = side(params)?;
            let row = candidate_row(
                &db.lock().unwrap(),
                project,
                &exploration.approaches[index],
                params,
            )?;
            workspace::idle(db, &row)?;
            changed.approaches[index].launch = None;
            changed.approaches[index].review = None;
        }
        "mission/alternativeCriteria" => {
            let criteria = required(&params["criteria"], 1200, "Shared criteria")?;
            let command = required(&params["command"], 800, "Shared check command")?;
            if (criteria.as_str(), command.as_str())
                == (changed.criteria.as_str(), changed.command.as_str())
            {
                return Ok(json!({"revision":plan.revision}));
            }
            changed.criteria = criteria;
            changed.command = command;
            changed.criteria_id = new_id();
        }
        "mission/alternativeReview" => {
            let index = side(params)?;
            let row = candidate_row(
                &db.lock().unwrap(),
                project,
                &exploration.approaches[index],
                params,
            )?;
            workspace::local_idle(db, &row)?;
            let (head, _) = tree(exploration, &row).await?;
            ensure!(
                params["head"] == head,
                "The approach changed. Review the current revision."
            );
            changed.approaches[index].review = Some(ReviewNote {
                head,
                note: required(&params["note"], 1600, "Review note")?,
            });
        }
        "mission/alternativeChoose" => {
            let index = side(params)?;
            let row = candidate_row(
                &db.lock().unwrap(),
                project,
                &exploration.approaches[index],
                params,
            )?;
            workspace::local_idle(db, &row)?;
            let owner = task(&plan, params)?;
            ensure!(
                plan.tasks[owner].launch.is_none(),
                "This mission task already started"
            );
            let launch = exploration.approaches[index]
                .launch
                .as_ref()
                .context("Start the chosen approach first")?;
            let expected: [Proof; 2] = serde_json::from_value(params["proofs"].clone())?;
            let compared = comparison(db, project, &plan, owner, exploration).await?;
            ensure!(
                compared.iter().all(|a| a["state"] != "upstreamChanged"),
                "Upstream evidence changed. Prepare a fresh Muse turn for each affected approach."
            );
            ensure!(
                compared
                    .iter()
                    .zip(&expected)
                    .all(|(a, proof)| a["proof"] == json!(proof)),
                "Comparison evidence changed. Refresh and run the current checks."
            );
            let selected = &expected[index];
            ensure!(
                selected.outcome == "passed",
                "Carry forward an approach with a passing shared check"
            );
            let reason = required(&params["reason"], 1200, "Decision rationale")?;
            let (_, fingerprint) = tree(exploration, &row).await?;
            ensure!(
                fingerprint == selected.fingerprint,
                "The chosen worktree changed"
            );
            adoption = Some((
                owner,
                row["id"]
                    .as_str()
                    .context("Approach session missing")?
                    .to_owned(),
                launch.clone(),
                Evidence {
                    turn_id: selected.turn_id.clone(),
                    revision: fingerprint,
                    note: reason.clone(),
                    handoff_id: None,
                    acceptance_id: id.into(),
                },
            ));
            changed.choice = Some(Choice {
                approach: index,
                reason,
                evidence: expected.map(Some),
            });
        }
        _ => anyhow::bail!("Unsupported exploration action"),
    }
    let guard = db.lock().unwrap();
    let (mut latest, _) = load(&guard, project)?;
    verify_revision(&latest, params)?;
    latest.alternatives.insert(task_id.into(), changed);
    if let Some((owner, session, launch, evidence)) = adoption {
        latest.tasks[owner].spec.session_id = Some(session);
        latest.tasks[owner].launch = Some(launch);
        latest.tasks[owner].evidence = Some(evidence);
    }
    store(&guard, project, &mut latest)?;
    Ok(json!({"revision":latest.revision}))
}

impl Exploration {
    pub(super) fn open(&self) -> bool {
        self.choice.is_none() && !self.closed
    }

    pub(super) fn chosen(&self) -> bool {
        self.choice.is_some()
    }

    pub(super) fn forget_upstream(&mut self, removed: &BTreeSet<String>) -> bool {
        let mut changed = false;
        for approach in &mut self.approaches {
            if let Some(launch) = &mut approach.launch
                && !launch.text.is_empty()
                && launch.upstream.keys().any(|id| removed.contains(id))
            {
                launch.text.clear();
                changed = true;
            }
        }
        changed
    }

    /// Remove copied session content even if the start command was compacted first.
    pub(super) fn forget(&mut self, start_id: &str) -> bool {
        let Some(index) = self.approaches.iter().position(|a| a.start_id == start_id) else {
            return false;
        };
        let approach = &mut self.approaches[index];
        if let Some(choice) = &mut self.choice {
            choice.evidence[index] = None;
        }
        approach.launch = None;
        approach.review = None;
        true
    }
}
