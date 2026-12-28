mod architecture;
mod attachments;
mod auth;
mod base_update;
mod browser;
mod browser_reproduction;
mod browser_snapshot;
mod computer_use;
mod coordination;
mod creative;
mod credentials;
mod data;
mod db;
mod decisions;
mod dedicated;
mod delivery;
mod ecosystem;
mod git;
mod insights;
mod linked_browser;
mod living_agents;
mod metrics;
mod mission;
mod operations;
mod peer;
mod project_browser_checks;
mod projects;
mod relay;
mod relay_identity;
mod relay_mcp;
mod review;
mod screenshots;
mod search;
mod session_names;
mod ship;
mod staging;
mod storage_cleanup;
mod studio;
mod support;
#[cfg(test)]
mod test_cleanup;
mod unsaved;
mod usage;
mod worker;
mod workspace;

/// Capabilities this supervisor offers the desktop app, reported in every status snapshot.
const FEATURES: &[&str] = &[
    "architecture",
    "livingStudio",
    "creativeWorkspace",
    "livingWorkspace",
    "projectIntelligence",
    "storageCleanup",
    "browserVerification",
    "browserEvidence",
    "browserJourneys",
    "browserReproduction",
    "projectBrowserChecks",
    "linkedBrowserVerification",
    "desktopWindowSharing",
    #[cfg(target_os = "macos")]
    "browserComputerUseOptIn",
    "agentEcosystem",
    "livingDelivery",
    "livingOperations",
    "skills",
    "usage",
    "modelSelection",
    "sessionSettings",
    "sessionPermissions",
    "diagnostics",
    "taskWorkspaces",
    "accounts",
    "drafts",
    "localRelay",
    "relayDrafts",
    "relayViews",
    "relayUnread",
    "relayMap",
    "relayWorkspaceTrust",
    "sessionNames",
    "projects",
    "projectWorktrees",
    "dataLifecycle",
    "search",
    "continuation",
    "projectContextUpdates",
    "attachments",
    "transcriptExport",
    "usageLatest",
    "usageHistory",
    "supportReport",
    "compaction",
    "livingAgents",
    "effortPresets",
    "testReuse",
    "decisionAssistance",
    "decisionTriage",
    "decisionTool",
    "idleStop",
    "parallelDelivery",
    "projectMission",
    "missionAlternatives",
];

use anyhow::{Context, Result, bail, ensure};
use fs2::FileExt;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    env, fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    sync::{Semaphore, mpsc, oneshot},
    task::JoinSet,
    time::{interval, timeout},
};
use tokio_util::codec::{Framed, LinesCodec};
use uuid::Uuid;
use worker::{Broker, SharedDb, Worker};

#[derive(Clone)]
struct Lane {
    actor: Arc<tokio::sync::Mutex<Actor>>,
    admission: Arc<Semaphore>,
    terminal: Arc<tokio::sync::Mutex<()>>,
    tail: Arc<Mutex<Option<oneshot::Receiver<()>>>>,
}
impl Lane {
    fn new(actor: Actor) -> Self {
        Self {
            actor: Arc::new(tokio::sync::Mutex::new(actor)),
            admission: Arc::new(Semaphore::new(4)),
            terminal: Arc::new(tokio::sync::Mutex::new(())),
            tail: Arc::new(Mutex::new(None)),
        }
    }
}

struct Actor {
    started_session: Option<String>,
    db: SharedDb,
    workers: HashMap<String, Worker>,
    node: String,
    script: PathBuf,
    broker: Arc<tokio::sync::Mutex<Option<Arc<Broker>>>>,
    target: Option<String>,
}
impl Actor {
    fn row(&self, id: &str) -> Result<Value> {
        self.db
            .lock()
            .unwrap()
            .get("sessions", id)?
            .context("Unknown session")
    }
    fn save(&self, row: &Value) -> Result<()> {
        self.db
            .lock()
            .unwrap()
            .put("sessions", row["id"].as_str().unwrap(), row)
    }
    async fn launch(
        &mut self,
        row: &mut Value,
        trust_workspace: bool,
        computer_use: bool,
    ) -> Result<()> {
        projects::check_session(row).await?;
        let id = row["id"].as_str().unwrap().to_string();
        // Persist the intended budget, then retain interruption facts written during old-worker drain.
        self.save(row)?;
        if let Some(mut old) = self.workers.remove(&id) {
            old.stop().await;
            *row = self.row(&id)?;
        }
        let generation = row["generation"].as_u64().unwrap_or(0) + 1;
        row["generation"] = json!(generation);
        // F1: the new host generation's helper proves itself with a fresh capability.
        relay_identity::issue(&id, generation);
        row["lifecycle"] = json!("recovering");
        row["state"]["current"] = json!(false);
        row["state"]["relayToolsAvailable"] = json!(false);
        self.save(row)?;
        if generation > 1 {
            studio::runtime::stop_session(&id).await;
        }
        studio::release_session(&id)?;
        let worker = Worker::spawn(
            &self.node,
            &self.script,
            self.db.clone(),
            id.clone(),
            generation,
            &self.broker,
            worker::HostOptions {
                trust_workspace,
                computer_use: cfg!(target_os = "macos") && computer_use,
            },
        )
        .await
        .inspect_err(|_| relay_identity::revoke(&id, generation))?;
        {
            let db = self.db.lock().unwrap();
            *row = db
                .get("sessions", &id)?
                .context("Starting session disappeared")?;
            row["handshake"] = worker.ready["handshake"].clone();
            row["durability"] = worker.ready["durability"].clone();
            db.put("sessions", &id, row)?;
        }
        self.workers.insert(id, worker);
        Ok(())
    }
    /// The lowest reasoning effort the session's model advertises, applied with `setEffort`.
    /// `None` when the model has no effort levels.
    async fn economical(&mut self, id: &str, session: &str) -> Result<Option<String>> {
        let catalog = self
            .workers
            .get_mut(session)
            .context("Worker unavailable")?
            .call(json!({"id":Uuid::new_v4().to_string(),"operation":"models","params":{"sessionId":session}}))
            .await?;
        ensure!(catalog.get("error").is_none(), "Model catalog unavailable");
        let row = self.row(session)?;
        let active = row["state"]["modelRoute"]["modelId"].clone();
        let models = catalog["result"]["models"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let model = models
            .iter()
            .find(|m| m["modelId"] == active)
            .or_else(|| models.iter().find(|m| m["isActive"] == true));
        let Some(variants) = model.and_then(|m| m["variants"].as_array()) else {
            return Ok(None);
        };
        const ORDER: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
        let requested = row["specialist"]["effort"].as_str().unwrap_or("");
        let Some(lowest) = variants
            .iter()
            .filter_map(Value::as_str)
            .filter(|v| requested.is_empty() || *v == requested)
            .min_by_key(|v| ORDER.iter().position(|o| o == v).unwrap_or(ORDER.len()))
        else {
            return Ok(None);
        };
        if row["state"]["reasoningEffort"] == lowest {
            return Ok(Some(lowest.to_owned()));
        }
        let lowest = lowest.to_owned();
        let effort = format!("{id}-effort");
        let result = self
            .dispatch(
                &effort,
                "setEffort",
                json!({"sessionId":session,"reasoningEffort":lowest}),
                session,
                None,
            )
            .await?;
        ensure!(
            ["applied", "accepted"].contains(&result["status"].as_str().unwrap_or("")),
            "Muse did not apply the requested effort"
        );
        Ok(Some(lowest))
    }
    async fn dispatch(
        &mut self,
        id: &str,
        operation: &str,
        params: Value,
        session: &str,
        wire: Option<Value>,
    ) -> Result<Value> {
        let launching = operation == "turn"
            || (operation == "agentControl" && living_agents::launches(&params));
        let admission = if launching {
            Some(studio::ADMISSION.lock().await)
        } else {
            None
        };
        if launching {
            let row = self.row(session)?;
            studio::check_turn(&row)?;
            if row["state"]["relayWorkspaceTrusted"] == true {
                workspace::check_trusted_root(&row)?;
            }
        }
        let mut outgoing = wire.unwrap_or_else(|| params.clone());
        let briefed = ecosystem::wire(&self.db.lock().unwrap(), session, operation, &mut outgoing)?;
        let reservation = self.db.lock().unwrap().get("commands", id)?;
        let wire_id = reservation
            .as_ref()
            .filter(|c| c["relayReservation"] == true)
            .and_then(|c| c["commandId"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::now_v7().to_string());
        let mut command = json!({"id":id,"operation":operation,"params":params,"sessionId":session,"commandId":wire_id,"status":"sending","createdAtMillis":db::now_ms()});
        if briefed {
            command["specialistBrief"] = json!(true);
        }
        if let Some(reservation) = reservation.filter(|c| c["relayReservation"] == true) {
            command["relayMessageId"] = reservation["relayMessageId"].clone();
        }
        {
            let db = self.db.lock().unwrap();
            db.journal_admits()?;
            db.put("commands", id, &command)?; // synchronous=FULL: durable before dispatch
        }
        drop(admission);
        let worker = self
            .workers
            .get_mut(session)
            .context("Muse is unavailable for this session")?;
        let response = worker
            .call(json!({"id":wire_id,"commandId":wire_id,"operation":operation,"params":outgoing}))
            .await;
        // Preserve a terminal fact that arrived before the admission response.
        let db = self.db.lock().unwrap();
        let prior = db.get("commands", id)?.unwrap();
        match response {
            Ok(response) if response.get("error").is_none() => {
                command["result"] = response["result"].clone();
                command["status"] = if prior["status"] == "applied"
                    || (["setPermissionProfile", "setApprovalMode"].contains(&operation)
                        && matches!(
                            response["result"]["applyOutcome"].as_str(),
                            Some("completed" | "noop")
                        )) {
                    json!("applied")
                } else if response["result"]["status"] == "accepted" {
                    json!("accepted")
                } else {
                    json!("applied")
                };
            }
            Ok(response) => {
                command["status"] = json!(if response["error"]["rejected"] == true {
                    "rejected"
                } else {
                    "outcomeUnknown"
                });
                command["error"] = response["error"].clone();
                if let Some(receipt) = response["error"].get("receipt") {
                    command["result"] = receipt.clone();
                    command["status"] = json!("applied");
                }
            }
            Err(error) => {
                command["status"] = json!("outcomeUnknown");
                command["error"] = json!({"message":error.to_string()});
            }
        }
        if prior["status"] == "applied" {
            command["status"] = json!("applied");
        }
        if briefed && matches!(command["status"].as_str(), Some("applied" | "accepted")) {
            let mut row = db.get("sessions", session)?.context("Missing session")?;
            row["specialistBriefed"] = json!(true);
            db.put("sessions", session, &row)?;
        }
        if operation == "agentControl"
            && living_agents::branching(&command["params"])
            && command["status"] == "applied"
        {
            self.started_session = living_agents::persist_branch(&db, &mut command)?;
        } else if operation == "turn"
            && let Some(check) = command["params"].get("browserCheck")
            && let Some(turn_id) = command["result"]["turnId"].as_str()
            && let Some(mut row) = db.get("sessions", session)?
        {
            let transaction = db.0.unchecked_transaction()?;
            db.put("commands", id, &command)?;
            let mut checks = row["browserChecks"].as_array().cloned().unwrap_or_default();
            checks.push(
                json!({"turnId":turn_id,"sourceTurnId":check["sourceTurnId"],
                "artifactId":check["artifactId"],"url":check["url"],"criteria":check["criteria"],
                "folderId":check["folderId"],"steps":check["steps"],"linkedTabId":check["linkedTabId"]}),
            );
            for expired in checks.iter().take(checks.len().saturating_sub(100)) {
                transaction.execute(
                    "DELETE FROM browser_screenshots WHERE session=?1 AND turn=?2",
                    rusqlite::params![session, expired["turnId"].as_str()],
                )?;
            }
            checks.drain(..checks.len().saturating_sub(100));
            row["browserChecks"] = json!(checks);
            db.put("sessions", session, &row)?;
            transaction.commit()?;
        } else {
            db.put("commands", id, &command)?;
        }
        Ok(command)
    }
    fn record_recovery_failure(&self, session: &str, error: &anyhow::Error) -> Result<()> {
        let db = self.db.lock().unwrap();
        let mut row = db
            .get("sessions", session)?
            .context("Recovery session disappeared")?;
        row["lifecycle"] = json!("interrupted");
        row["state"]["current"] = json!(false);
        row["recoveryError"] = json!(error.to_string());
        row["retryAfter"] = json!(db::now_ms() + 1500);
        db.put("sessions", session, &row)
    }
    async fn recover(
        &mut self,
        id: &str,
        request: Option<(&str, Value)>,
        trust_workspace: bool,
        wire: Option<Value>,
    ) -> Result<Value> {
        let mut row = self.row(id)?;
        ensure!(
            row["durability"] == "durable",
            "Recovery unsupported for ephemeral or unfamiliar durability"
        );
        ensure!(
            row["attempts"].as_u64().unwrap_or(0) < 2,
            "Recovery retry limit reached; explicit resume required"
        );
        let computer_use = request
            .as_ref()
            .and_then(|(_, params)| params["computerUse"].as_bool())
            .unwrap_or(row["browserComputerUseEnabled"] == true);
        // Revocation must survive even a failed resume. Enabling takes effect
        // durably only once the new host confirms its current projection.
        if !computer_use {
            row["browserComputerUseEnabled"] = json!(false);
        }
        let now = db::now_ms() as u64;
        let mut times: Vec<u64> = row["recentReconnects"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_u64)
            .filter(|t| *t <= now && now - *t < 60_000)
            .take(4)
            .collect();
        if request.is_some() {
            times.clear();
        }
        if times.len() >= 4 {
            row["attempts"] = json!(2);
            self.save(&row)?;
            bail!("The session keeps stopping. Check Muse before trying again");
        }
        times.push(now);
        row["recentReconnects"] = json!(times);
        row["attempts"] = json!(row["attempts"].as_u64().unwrap_or(0) + 1);
        // Charge failures that happen before a replacement worker even starts.
        self.save(&row)?;
        let result = async {
            self.launch(&mut row, trust_workspace, computer_use).await?;
            if row["durability"] != "durable" {
                bail!("Replacement host is not durable");
            }
            let (recovery_id, params) = request
                .map(|(request_id, params)| (request_id.to_owned(), params))
                .unwrap_or_else(|| {
                    (
                        format!("recovery_{}", Uuid::new_v4()),
                        json!({"sessionId":id}),
                    )
                });
            let command = self
                .dispatch(&recovery_id, "resume", params, id, wire)
                .await?;
            if command["status"] == "rejected" || command["status"] == "outcomeUnknown" {
                bail!("Resume failed: {}", command["error"]);
            }
            let current = {
                let db = self.db.lock().unwrap();
                let mut row = db
                    .get("sessions", id)?
                    .context("Recovery session disappeared")?;
                let current = row["state"]["current"] == true;
                if current {
                    row["lifecycle"] = json!("connected");
                    row["browserComputerUseEnabled"] = json!(computer_use);
                    row["recoveryError"] = Value::Null;
                    row["retryAfter"] = json!(0);
                    row["attempts"] = json!(0);
                    db.put("sessions", id, &row)?;
                }
                current
            };
            if !current {
                bail!("Recovery did not converge to current state");
            }
            Ok(command)
        }
        .await;
        if result.is_err()
            && let Some(mut worker) = self.workers.remove(id)
        {
            worker.stop().await;
        }
        result
    }
    async fn recovery_tick(&mut self) -> Result<()> {
        let Some(target) = self.target.as_deref() else {
            return Ok(());
        };
        let row = self.row(target)?;
        if row["lifecycle"] == "interrupted"
            && row["durability"] == "durable"
            && row["attempts"].as_u64().unwrap_or(0) < 2
        {
            let id = row["id"].as_str().unwrap();
            if let Err(error) = self.recover(id, None, false, None).await {
                self.record_recovery_failure(id, &error)?;
            }
        }
        Ok(())
    }
    async fn handle(&mut self, request: Value) -> Result<Value> {
        let mut operation = request["operation"]
            .as_str()
            .context("Operation required")?;
        if operation == "status" {
            let db = self.db.lock().unwrap();
            let commands = db.recent_commands(100)?;
            let relay = relay::snapshot(&db)?;
            return Ok(
                json!({"pid":std::process::id(),"version":db.version(),"appVersion":env!("CARGO_PKG_VERSION"),"features":FEATURES,"relayUnread":relay["unread"],"relayConnections":relay["connections"],"sessions":session_names::list(&db)?,"commands":commands,"storage":unsaved::report(),"dataRecovery":data::recovery(&db)?}),
            );
        }
        let mut params = request.get("params").cloned().unwrap_or_else(|| json!({}));
        ensure!(params.is_object(), "Params must be an object");
        if operation == "studio/insert" {
            return studio::assets::insert(&self.db, &params).await;
        }
        if operation == "studio/runtime" {
            return studio::runtime::handle(&self.db, &params).await;
        }
        if operation == "studio/edit" {
            return studio::handle(&self.db, &params).await;
        }
        let mut alternative_base = None;
        let mut alternative_check = false;
        if operation.starts_with("mission/") {
            let id = request["id"]
                .as_str()
                .context("Mission request identity required")?;
            ensure!(
                !id.is_empty()
                    && id.len() <= 100
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte)),
                "Invalid mission request identity"
            );
            let (next, wire) = match operation {
                "mission/alternativeStart" => {
                    let (wire, base) = mission::alternatives::prepare_start(
                        &self.db.lock().unwrap(),
                        &params,
                        id,
                    )?;
                    alternative_base = Some(base);
                    ("start", wire)
                }
                "mission/alternativeCheck" => {
                    alternative_check = true;
                    (
                        "workspace/run",
                        mission::alternatives::prepare_check(&self.db, &params, id).await?,
                    )
                }
                "mission/alternativeLaunch" => (
                    "turn",
                    mission::alternatives::prepare_launch(&self.db, &params, id).await?,
                ),
                "mission/launch" => match mission::launch(&self.db, &params, id).await {
                    Ok(wire) => ("turn", wire),
                    Err(error)
                        if error.is::<mission::outcome::AtCapacity>()
                            && params["scheduled"] == true =>
                    {
                        return Ok(json!({"status":"waitingForSlot"}));
                    }
                    Err(error) => return Err(error),
                },
                "mission/plan" | "mission/reviewPreview" | "mission/review" => {
                    let session = params["sessionId"]
                        .as_str()
                        .context("Choose a reviewer session")?;
                    let response = self
                        .workers
                        .get_mut(session)
                        .context("Reconnect the reviewer session before continuing")?
                        .call(json!({"id":Uuid::new_v4().to_string(),
                            "operation":"permissions","params":{"sessionId":session}}))
                        .await?;
                    ensure!(
                        response.get("error").is_none(),
                        "Muse could not confirm reviewer access. Try again."
                    );
                    let effective = &response["result"]["effective"];
                    if operation == "mission/reviewPreview" {
                        return mission::review_preview(&self.db, &params, effective).await;
                    }
                    if operation == "mission/plan" {
                        ensure!(
                            effective["permissionState"]["profileId"] == ":read-only",
                            "Choose a read-only planning session"
                        );
                        ("turn", mission::planning_turn(&self.db, &params)?)
                    } else {
                        (
                            "turn",
                            mission::review_launch(&self.db, &params, id, effective).await?,
                        )
                    }
                }
                _ => return mission::handle(&self.db, operation, &params, id).await,
            };
            params = wire;
            operation = next;
        }
        ensure!(
            alternative_base.is_some() || params.get("missionAlternative").is_none(),
            "Unsupported session field"
        );
        ensure!(
            alternative_check
                || (params.get("missionAlternativeCheck").is_none()
                    && params.get("missionAlternativeHead").is_none()),
            "Unsupported check field"
        );
        if operation.starts_with("relay/") {
            let id = request["id"].as_str().context("Request ID required")?;
            ensure!(
                !id.is_empty()
                    && id.len() <= 90
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
                "Invalid relay request ID"
            );
            if operation == "relay/workspaceTrust" {
                let session = params["sessionId"].as_str().context("Session required")?;
                let mut row = self.row(session)?;
                workspace::idle(&self.db, &row)?;
                ensure!(
                    row["lifecycle"] == "connected" && row["projectContextPending"].is_null(),
                    "Reconnect this session and settle any Project folder changes before reviewing workspace trust"
                );
                let workspace = row["workspace"].as_str().context("Workspace required")?;
                let trust = params["trusted"]
                    .as_bool()
                    .context("Trust choice required")?;
                let mut expected =
                    json!({"sessionId":session,"workspace":workspace,"trusted":trust});
                let connections = params.get("agentConnections");
                if let Some(ids) = connections {
                    ensure!(
                        trust && ids.is_array() && ids == &row["specialist"]["servers"],
                        "Review specialist connections first"
                    );
                    expected["agentConnections"] = ids.clone();
                }
                if let Some(project) = row.get("projectContext") {
                    expected["projectId"] = project["id"].clone();
                    expected["projectRevision"] = project["revision"].clone();
                    expected["generation"] = row["generation"].clone();
                }
                ensure!(
                    params == expected,
                    "The workspace changed. Review the folder before continuing"
                );
                if trust {
                    projects::check_session(&row).await?;
                    workspace::check_trusted_root(&row)?;
                    let reply = self.workers.get_mut(session).context("Muse host unavailable")?
                        .call(json!({"id":Uuid::new_v4().to_string(),"operation":"workspaceTrustScope",
                            "params":{"sessionId":session}})).await?;
                    let native = &reply["result"];
                    let native_root = native["workspaceRoot"]
                        .as_str()
                        .and_then(|path| dunce::canonicalize(path).ok());
                    ensure!(
                        native_root.as_deref() == Some(std::path::Path::new(workspace)),
                        "Muse could not verify the same workspace folder"
                    );
                    ensure!(
                        native["turnCount"].as_u64().is_some_and(|count| count > 0),
                        "Finish one task so Muse has a session checkpoint before restarting"
                    );
                }
                self.db.lock().unwrap().journal_admits()?;
                ensure!(
                    self.db.lock().unwrap().get("commands", id)?.is_none(),
                    "This trust request was already handled. Refresh the session"
                );
                row["attempts"] = json!(0);
                self.save(&row)?;
                let result = self
                    .recover(
                        session,
                        Some((
                            id,
                            json!({"sessionId":session,"agentConnections":connections}),
                        )),
                        trust,
                        None,
                    )
                    .await;
                if let Err(error) = &result
                    && self.row(session)?["generation"] != row["generation"]
                {
                    self.record_recovery_failure(session, error)?;
                }
                return result;
            }
            if operation == "relay/deliver" {
                let recipient = params["sessionId"].as_str().context("Recipient required")?;
                let row = self.row(recipient)?;
                // Existing delivery identities are reconciled even while a turn runs.
                let existing = params["messageId"].as_str().map(|id| format!("relay_{id}"));
                let admitted = match existing {
                    Some(id) => self.db.lock().unwrap().get("commands", &id)?.is_some(),
                    None => false,
                };
                if !admitted {
                    ensure!(
                        !mission::integration_session(&self.db, &row)?,
                        "This session is reserved for mission integration"
                    );
                    workspace::idle(&self.db, &row)?;
                }
                let (command_id, wire, reserved) = relay::delivery(self.db.clone(), &params)?;
                if !reserved {
                    return self
                        .db
                        .lock()
                        .unwrap()
                        .get("commands", &command_id)?
                        .context("Missing relay command");
                }
                let session = wire["sessionId"].as_str().unwrap();
                return self
                    .dispatch(&command_id, "turn", wire.clone(), session, None)
                    .await;
            }
            return relay::handle(self.db.clone(), operation, &params, id);
        }
        if [
            "presentation/get",
            "presentation/save",
            "drafts/get",
            "drafts/save",
            "artifact/capture",
            "artifact/check",
            "artifact/read",
            "review/list",
            "evidence/record",
        ]
        .contains(&operation)
        {
            let id = request["id"].as_str().context("Request ID required")?;
            ensure!(
                !id.is_empty()
                    && id.len() <= 100
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
                "Invalid request ID"
            );
            return timeout(
                Duration::from_secs(12),
                review::handle(self.db.clone(), operation, &params, id),
            )
            .await
            .context("Review inspection timed out")?;
        }
        if operation.starts_with("workspace/") || operation == "session/archive" {
            let session = params["sessionId"].as_str().context("Session required")?;
            let full = self.row(session)?;
            // Project sessions choose a folder; others act on their one workspace.
            let row = if ["workspace/discard", "session/archive"].contains(&operation) {
                full.clone()
            } else {
                let view = workspace::scoped(&full, params["folderId"].as_str())?;
                // R7: a moved or deleted folder is named plainly, not as a Git failure.
                if let Some(path) = view["workspace"].as_str() {
                    ensure!(
                        std::path::Path::new(path).is_dir(),
                        "This session's folder is no longer there: {path}. Put it back, or start a new session for its new location"
                    );
                }
                view
            };
            if operation == "workspace/files" || operation == "workspace/file" {
                return workspace::files(&row, &params).await;
            }
            if operation == "workspace/ship" {
                return timeout(
                    Duration::from_secs(55),
                    ship::handle(
                        &self.db,
                        &row,
                        &params,
                        request["id"].as_str().unwrap_or_default(),
                    ),
                )
                .await
                .context("Delivery timed out. Refresh before deciding what to do next.")?;
            }
            if operation == "workspace/inspect" {
                return workspace::inspect(&row).await;
            }
            if operation == "workspace/changes" {
                return staging::changes(&row).await;
            }
            if operation == "workspace/baseStatus" {
                return base_update::status(&self.db, &row, params["folderId"].as_str()).await;
            }
            if operation == "workspace/basePreview" {
                workspace::idle(&self.db, &row)?;
                return timeout(Duration::from_secs(50), base_update::preview(&row, &params))
                    .await
                    .context("Preview timed out; refresh and try again")?;
            }
            if operation == "workspace/reusable" {
                return workspace::reusable(&self.db, &row, &params).await;
            }
            ensure!(
                [
                    "workspace/run",
                    "workspace/stage",
                    "workspace/commit",
                    "workspace/discard",
                    "workspace/push",
                    "workspace/pullRequest",
                    "workspace/baseApply",
                    "workspace/baseStage",
                    "workspace/baseFinish",
                    "workspace/baseAbort",
                    "session/archive"
                ]
                .contains(&operation),
                "Unsupported workspace operation"
            );
            let id = request["id"]
                .as_str()
                .context("Stable request ID required")?;
            ensure!(
                !id.is_empty()
                    && id.len() <= 100
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
                "Invalid request ID"
            );
            if let Some(previous) = self.db.lock().unwrap().get("commands", id)? {
                db::same_request(&previous, operation, &params)?;
                return Ok(previous);
            }
            if ["workspace/push", "workspace/pullRequest"].contains(&operation) {
                ensure!(
                    row["missionAlternative"].is_null(),
                    "Carry an approach forward and deliver it through the mission integration"
                );
            }
            if operation == "session/archive" {
                ensure!(row["lifecycle"] != "archived", "Session already archived");
                mission::check_archive(&self.db, &row)?;
                ensure!(
                    row["state"]["current"] != true || row["state"]["activeTurnId"].is_null(),
                    "Cancel the active Muse turn before archiving"
                );
                ensure!(
                    !self.db.lock().unwrap().test_running(session)?,
                    "Wait for the test command to finish"
                );
            } else if !(operation == "workspace/discard" && row["lifecycle"] == "archived") {
                if alternative_check
                    || (["workspace/run", "workspace/push", "workspace/pullRequest"]
                        .contains(&operation)
                        && mission::integration_worktree(&self.db, &row)?)
                {
                    workspace::local_idle(&self.db, &row)?;
                } else {
                    workspace::idle(&self.db, &row)?;
                }
            }
            if ["workspace/push", "workspace/pullRequest"].contains(&operation) {
                ensure!(row["lifecycle"] != "archived", "This session is archived");
                mission::delivery_gate(&self.db, &row).await?;
                ensure!(
                    !delivery::running(&self.db, session)?,
                    "Wait for the current push or pull request to finish"
                );
            }
            if [
                "workspace/stage",
                "workspace/commit",
                "workspace/push",
                "workspace/pullRequest",
            ]
            .contains(&operation)
            {
                ensure!(
                    !base_update::has_merge(&row).await?,
                    "Finish or abort the pending merge before delivery"
                );
            }
            if operation == "workspace/push" {
                ensure!(
                    !base_update::needs_check(&self.db, &row, params["folderId"].as_str()).await?,
                    "Run fresh passing checks on this revision before pushing the base update"
                );
            }
            if operation.starts_with("workspace/base") {
                ensure!(
                    !delivery::running(&self.db, session)?,
                    "Wait for the current delivery action to finish"
                );
            }
            let _workspace_reference = if operation == "workspace/discard" {
                Some(storage_cleanup::workspace_reference()?)
            } else {
                None
            };
            let admission = if matches!(
                operation,
                "workspace/run"
                    | "workspace/commit"
                    | "workspace/discard"
                    | "workspace/baseApply"
                    | "workspace/baseAbort"
                    | "workspace/baseFinish"
            ) {
                let lock = studio::ADMISSION.lock().await;
                studio::check_turn(&row)?;
                Some(lock)
            } else {
                None
            };
            let _change = if admission.is_some() {
                Some(studio::reserve_change(&row)?)
            } else {
                None
            };
            drop(admission);
            if let Some(previous) = workspace::begin(&self.db, id, operation, &params, session)? {
                return Ok(previous);
            }
            if operation == "workspace/baseApply" {
                let result = base_update::apply(&self.db, &row, &params, id).await;
                return workspace::finish(&self.db, id, result);
            }
            if operation.starts_with("workspace/base") {
                let result = base_update::change(&self.db, &row, &params, operation).await;
                return workspace::finish(&self.db, id, result);
            }
            if operation == "workspace/run" {
                return match workspace::run(self.db.clone(), row, id.to_owned(), params).await {
                    Ok(result) => Ok(result),
                    Err(error) => workspace::finish(&self.db, id, Err(error)),
                };
            }
            if ["workspace/push", "workspace/pullRequest"].contains(&operation) {
                // Network work runs in the background; status reports its outcome.
                return delivery::spawn(
                    self.db.clone(),
                    row,
                    id.to_owned(),
                    operation.to_owned(),
                    params,
                );
            }
            if operation == "workspace/stage" {
                return workspace::finish(&self.db, id, staging::stage(&row, &params).await);
            }
            if operation == "workspace/commit" {
                // A revision selects the commit of exactly the staged index; without one, the
                // original guarded commit of every Git-visible change (protocol compatibility).
                let result = if params.get("revision").is_some() {
                    staging::commit(&row, &params).await
                } else {
                    workspace::commit(&row, &params).await
                };
                return workspace::finish(&self.db, id, result);
            }
            if operation == "workspace/discard" {
                // Validate the exact content before stopping the worker, then check again before removal.
                workspace::confirm_discard(&row, &params).await?;
            }
            studio::runtime::stop_session(session).await;
            studio::release_session(session)?;
            if let Some(mut worker) = self.workers.remove(session) {
                worker.stop().await;
            }
            let mut archived = self.row(session)?;
            archived["lifecycle"] = json!("archived");
            archived["state"]["current"] = json!(false);
            archived["archivedAtMillis"] = json!(db::now_ms());
            {
                let db = self.db.lock().unwrap();
                let tx = db.0.unchecked_transaction()?;
                db.put("sessions", session, &archived)?;
                tx.execute(
                    "DELETE FROM presentation WHERE id=?1",
                    [format!("agent-binding:{session}")],
                )?;
                tx.commit()?;
            }
            // An archived session is read-only, so images waiting in its composer can go.
            attachments::remove_session(&lascoria_runtime::state_dir(), session);
            let result = if operation == "workspace/discard" {
                workspace::discard(&archived, &params).await
            } else {
                Ok(json!({"archived":session,"workspaceRetained":true}))
            };
            if operation == "workspace/discard" && result.is_ok() {
                archived["workspaceDiscarded"] = json!(true);
                self.save(&archived)?;
            }
            return workspace::finish(&self.db, id, result);
        } else if [
            "transcript",
            "output",
            "models",
            "usage",
            "skills",
            "permissions",
            "browserSetupRead",
            "agentInventory",
        ]
        .contains(&operation)
        {
            let session = params["sessionId"].as_str().context("Session required")?;
            ensure!(
                self.row(session)?["state"]["current"] == true,
                "Session state unavailable"
            );
            let response = self
                .workers
                .get_mut(session)
                .context("Worker unavailable")?
                .call(
                    json!({"id":Uuid::new_v4().to_string(),"operation":if operation == "output" {"readOutput"} else if ["models", "usage", "skills", "permissions", "browserSetupRead", "agentInventory"].contains(&operation) {operation} else {"inspect"},"params":params}),
                )
                .await?;
            ensure!(
                response.get("error").is_none(),
                "Session read failed: {}",
                response["error"]
            );
            if operation == "usage" {
                // Every host reports the same account windows: answer with the freshest one.
                if !response["result"]["usage"].is_null() {
                    usage::record(&response["result"]["usage"], db::now_ms() as u64);
                }
                return Ok(usage::latest());
            }
            return Ok(response["result"].clone());
        }
        if operation == "stop" {
            let sessions = {
                let db = self.db.lock().unwrap();
                unsaved::ensure_saved(&db)?;
                db.all("sessions")?
            };
            let expected: Vec<&str> = sessions
                .iter()
                .map(|row| row["id"].as_str().unwrap())
                .collect();
            ensure!(
                params["sessions"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().all(Value::is_string)),
                "Stop session IDs must be strings"
            );
            let actual: Vec<&str> = params["sessions"]
                .as_array()
                .context("Stop must name all affected sessions")?
                .iter()
                .filter_map(Value::as_str)
                .collect();
            ensure!(
                actual == expected,
                "Affected sessions changed; refresh status before stop"
            );
            if params["onlyIfIdle"] == true
                && sessions.iter().any(|row| {
                    !row["state"]["activeTurnId"].is_null()
                        || row["state"]["approvals"]
                            .as_array()
                            .is_some_and(|v| !v.is_empty())
                        || row["state"]["userInputs"]
                            .as_array()
                            .is_some_and(|v| !v.is_empty())
                        || matches!(row["lifecycle"].as_str(), Some("starting" | "recovering"))
                })
            {
                return Ok(json!({"stopping":false,"reason":"busy"}));
            }
            return Ok(json!({"stopping":true,"sessions":expected}));
        }
        ensure!(
            [
                "start",
                "turn",
                "steer",
                "cancel",
                "decide",
                "answer",
                "resume",
                "setModel",
                "setEffort",
                "permissionPreflight",
                "setPermissionProfile",
                "setApprovalMode",
                "compact",
                "agentControl",
                "browserSetupStart"
            ]
            .contains(&operation),
            "Unsupported operation"
        );
        let id = request["id"]
            .as_str()
            .context("Stable request ID required")?;
        ensure!(
            !id.is_empty()
                && id.len() <= 100
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
            "Invalid request ID"
        );
        // Bind first: a guard in an `if let` scrutinee would stay locked for the whole block.
        let previous = self.db.lock().unwrap().get("commands", id)?;
        if let Some(previous) = previous {
            db::same_request(&previous, operation, &params)?;
            if let Some(session) = previous["sessionId"].as_str() {
                // A reply lost after the receipt: reconcile the folder change it carried.
                projects::settle_pending(&self.db.lock().unwrap(), session)?;
            }
            return Ok(previous); // No automatic replay of uncertain side effects.
        }
        self.db.lock().unwrap().journal_admits()?;
        let session_slot = if operation == "start"
            || (operation == "agentControl" && living_agents::branching(&params))
        {
            Some(living_agents::reserve(&self.db.lock().unwrap())?)
        } else {
            None
        };
        if operation == "start" {
            let _workspace_reference = storage_cleanup::workspace_reference()?;
            let project = projects::selected(&self.db.lock().unwrap(), &params)?;
            if let Some(project) = &project {
                projects::check_session(&json!({"projectContext":project})).await?;
            }
            let specialist = ecosystem::bind(&self.db.lock().unwrap(), &params, project.as_ref())?;
            let initial_name = session_names::validate(params.get("name"))?;
            // Continuing archived work starts a separate session; the archive stays read-only.
            let continued_from = match params.get("continuedFrom") {
                None => None,
                Some(value) => {
                    let from = value.as_str().context("Invalid continued session")?;
                    let prior = self
                        .db
                        .lock()
                        .unwrap()
                        .get("sessions", from)?
                        .context("Unknown archived session")?;
                    ensure!(
                        prior["lifecycle"] == "archived",
                        "Only archived sessions can be continued"
                    );
                    Some(from.to_owned())
                }
            };

            if let Some(profile) = params.get("permissionProfile") {
                ensure!(
                    matches!(
                        profile.as_str(),
                        Some(":ask-me" | ":auto-review" | ":read-only" | ":unrestricted")
                    ),
                    "Choose Ask me, Auto-review, Read-only or Unrestricted"
                );
                ensure!(
                    profile != ":unrestricted" || params["permissionProfileConfirmed"] == true,
                    "Confirm Unrestricted before starting this session"
                );
            }
            if let Some(model) = params.get("modelId") {
                ensure!(
                    model.as_str().is_some_and(|id| !id.is_empty()
                        && id.len() <= 200
                        && id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.:/".contains(&b))),
                    "Invalid model ID"
                );
            }
            let workspace = if let Some(project) = &project {
                PathBuf::from(
                    project["folders"][0]["path"]
                        .as_str()
                        .context("Project default folder required")?,
                )
            } else {
                let path = dunce::canonicalize(
                    params["workspace"].as_str().context("Workspace required")?,
                )?;
                ensure!(path.is_dir(), "Workspace must be a directory");
                path
            };

            let reproduction = if let Some(raw) = params.get("browserReproductionId") {
                let id: Uuid = serde_json::from_value(raw.clone())
                    .context("Browser check identity required")?;
                let db = self.db.lock().unwrap();
                let check = browser_reproduction::get(&db, id)?;
                let source = db
                    .get("sessions", &check.session_id)?
                    .context("Browser check source is unavailable")?;
                ensure!(
                    project.is_none()
                        && params["isolated"] == true
                        && source["lifecycle"] != "archived"
                        && source["workspace"]
                            .as_str()
                            .is_some_and(|path| std::path::Path::new(path) == workspace),
                    "Start this fix in an isolated worktree from the check's source session"
                );
                Some(id)
            } else {
                None
            };
            let session = Uuid::now_v7().to_string();
            self.started_session = Some(session.clone());
            let mut managed = Value::Null;
            let mut managed_all: Option<Vec<Value>> = None;
            let workspace = if let Some(project) =
                project.as_ref().filter(|_| params["isolated"] == true)
            {
                workspace::check_roots(
                    project["folders"].as_array().map_or(&[][..], Vec::as_slice),
                )
                .await?;
                // Persist intent before filesystem effects. An uncertain retry never creates more worktrees.
                workspace::begin(&self.db, id, operation, &params, &session)?;
                let parent = lascoria_runtime::state_dir().join("worktrees");
                fs::create_dir_all(&parent)?;
                let parent = dunce::canonicalize(&parent)?;
                let folders = project["folders"].as_array().cloned().unwrap_or_default();
                let planned_all: Vec<Value> = folders.iter().enumerate().map(|(i, f)| json!({"folderId":f["id"],"name":f["name"],"source":f["path"],"path":parent.join(format!("{session}-{}", i + 1)),"branch":format!("lascoria/{session}")})).collect();
                let mut planned = json!({"id":session,"initialName":initial_name,"workspace":planned_all[0]["path"],"generation":0,"lifecycle":"starting","attempts":0,"interruptions":[],"state":{"current":false},"managedWorkspace":planned_all[0],"managedWorkspaces":planned_all});
                if alternative_base.is_some() {
                    planned["projectContext"] = json!(project);
                    planned["missionAlternative"] = params["missionAlternative"].clone();
                }
                self.save(&planned)?;
                match workspace::create_project(
                    &folders,
                    &parent,
                    &session,
                    alternative_base.as_deref(),
                )
                .await
                {
                    Ok(made) => {
                        managed = made[0].clone();
                        managed_all = Some(made);
                    }
                    Err(error) => {
                        planned["lifecycle"] = json!("failed");
                        planned["recoveryError"] = json!(error.to_string());
                        self.save(&planned)?;
                        return workspace::finish(&self.db, id, Err(error));
                    }
                }
                PathBuf::from(managed["path"].as_str().context("Worktree path missing")?)
            } else if params["isolated"] == true {
                // Persist intent before filesystem effects. An uncertain retry never creates another worktree.
                workspace::begin(&self.db, id, operation, &params, &session)?;
                let parent = lascoria_runtime::state_dir().join("worktrees");
                fs::create_dir_all(&parent)?;
                let target = dunce::canonicalize(&parent)?.join(&session);
                let mut planned = json!({"id":session,"initialName":initial_name,"workspace":target,"generation":0,"lifecycle":"starting","attempts":0,"interruptions":[],"state":{"current":false},"managedWorkspace":{"source":workspace,"path":target,"branch":format!("lascoria/{session}")}});
                self.save(&planned)?;
                match workspace::create(&workspace, &target, &session).await {
                    Ok(value) => managed = value,
                    Err(error) => {
                        planned["lifecycle"] = json!("failed");
                        planned["recoveryError"] = json!(error.to_string());
                        self.save(&planned)?;
                        return workspace::finish(&self.db, id, Err(error));
                    }
                }
                target
            } else {
                workspace
            };
            let mut row = json!({"id":session,"initialName":initial_name,"workspace":workspace,"generation":0,"lifecycle":"starting","attempts":0,"interruptions":[],"state":{"current":false}});
            row["managedWorkspace"] = managed;
            if let Some(reproduction) = reproduction {
                row["browserReproductionId"] = json!(reproduction);
            }
            if alternative_base.is_some() {
                row["missionAlternative"] = params["missionAlternative"].clone();
            }
            if let Some(all) = &managed_all {
                row["managedWorkspaces"] = json!(all);
            }
            if let Some(from) = &continued_from {
                row["continuedFrom"] = json!(from);
            }
            if let Some(project) = &project {
                row["projectContext"] = project.clone();
                row["projectContextReceipt"] = json!({"requestId":id,"status":"requested"});
            }
            if let Some((label, config)) = specialist {
                row["specialist"] = label;
                ecosystem::save_binding(&self.db.lock().unwrap(), &session, &config)?;
            }
            self.save(&row)?;
            drop(session_slot);
            if let Err(error) = self.launch(&mut row, false, false).await {
                row["lifecycle"] = json!("failed");
                row["recoveryError"] = json!(error.to_string());
                self.save(&row)?;
                if params["isolated"] == true {
                    return workspace::finish(&self.db, id, Err(error));
                }
                return Err(error);
            }
            let mut wire = json!({"sessionId":session,"workspace":workspace});
            if let Some(all) = &managed_all {
                // Muse works in the session's own worktrees, never the original checkouts.
                wire["workspaceRoots"] =
                    json!(all.iter().map(|m| m["path"].clone()).collect::<Vec<_>>());
            } else if let Some(project) = &project {
                wire["workspaceRoots"] = json!(
                    project["folders"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|f| f["path"].clone())
                        .collect::<Vec<_>>()
                );
            }
            if let Some(model) = params.get("modelId") {
                wire["modelId"] = model.clone();
            }
            wire["permissionProfile"] = params
                .get("permissionProfile")
                .cloned()
                .unwrap_or(json!(":ask-me"));
            let targeted = row["specialist"]["effort"]
                .as_str()
                .is_some_and(|s| !s.is_empty());
            let preset = if targeted { "specialist" } else { "economical" };
            let economical = targeted || params["effortPreset"] == "economical";
            let result = self
                .dispatch(id, operation, params, &session, Some(wire))
                .await?;
            {
                let db = self.db.lock().unwrap();
                let mut row = db
                    .get("sessions", &session)?
                    .context("Started session disappeared")?;
                if project.is_some() {
                    row["projectContextReceipt"] = json!({"requestId":id,"status":result["status"],"commandId":result["commandId"]});
                }
                row["lifecycle"] = json!(if result["status"] == "applied"
                    && row["state"]["current"] == true
                {
                    "connected"
                } else {
                    "interrupted"
                });
                db.put("sessions", &session, &row)?;
            }
            // T4: the optional economical preset lowers reasoning effort to the least the
            // model offers, as its own journalled command; the user can raise it any time.
            if result["status"] == "applied" && economical {
                let outcome = self.economical(id, &session).await;
                let db = self.db.lock().unwrap();
                if let Some(mut row) = db.get("sessions", &session)? {
                    row["effortPreset"] = match outcome {
                        Ok(Some(effort)) => json!({"preset":preset,"reasoningEffort":effort}),
                        Ok(None) => json!({"preset":preset,"unavailable":true}),
                        Err(error) => json!({"preset":preset,"error":error.to_string()}),
                    };
                    db.put("sessions", &session, &row)?;
                }
            }
            return Ok(result);
        }
        let session = params["sessionId"]
            .as_str()
            .context("Session target required")?;
        let mut row = self.row(session)?;
        ensure!(
            row["lifecycle"] != "archived",
            "Archived sessions are read-only"
        );
        // Model-visible notes and native roots are attached here from saved Projects only.
        ensure!(
            ["projectNote", "workspaceRoots", "images"]
                .iter()
                .all(|field| params.get(*field).is_none()),
            "Unsupported task field"
        );
        let mut replacement = None;
        let project_reference = if operation == "turn" && params.get("projectRevision").is_some() {
            Some(storage_cleanup::workspace_reference()?)
        } else {
            None
        };
        if operation == "turn" {
            ensure!(
                !mission::integration_session(&self.db, &row)?,
                "This session is reserved for mission integration"
            );
            projects::settle_pending(&self.db.lock().unwrap(), session)?;
            row = self.row(session)?;
            replacement = projects::replacement(&self.db.lock().unwrap(), &row, &params)?;
            ensure!(
                replacement.is_none() || row["specialist"].is_null(),
                "Start a new specialist session to change project folders"
            );
            match &replacement {
                Some(project) => {
                    projects::check_session(&json!({"projectContext":project})).await?
                }
                None => projects::check_session(&row).await?,
            }
            workspace::idle(&self.db, &row)?;
        } else {
            ensure!(
                params.get("projectRevision").is_none(),
                "Project folder changes apply only with a new task"
            );
        }
        if operation == "resume" {
            let computer_use = params["computerUse"].as_bool();
            match computer_use {
                Some(enabled) => ensure!(
                    cfg!(target_os = "macos")
                        && params == json!({"sessionId":session,"computerUse":enabled}),
                    "Computer Use can only be changed for a session on macOS"
                ),
                None => ensure!(
                    params == json!({"sessionId": session}),
                    "Resume accepts only sessionId or a Computer Use choice"
                ),
            }
            if row["state"]["current"] == true {
                workspace::idle(&self.db, &row)?;
                ensure!(
                    ["approvals", "userInputs"]
                        .into_iter()
                        .all(|field| { row["state"][field].as_array().is_none_or(Vec::is_empty) }),
                    "Resolve pending questions or approvals before reconnecting"
                );
            }
            let retain_workspace_trust =
                row["state"]["current"] == true && row["state"]["relayWorkspaceTrusted"] == true;
            if retain_workspace_trust {
                workspace::check_trusted_root(&row)?;
            }
            if computer_use.is_some() {
                ensure!(
                    row["state"]["current"] == true,
                    "Reconnect the session first"
                );
                ensure!(
                    row["durability"] == "durable",
                    "This session cannot reconnect"
                );
            }
            row["attempts"] = json!(0);
            self.save(&row)?;
            let session = session.to_owned();
            // Preserve only an already active, complete grant on an idle, current host.
            // Recovery from a lost host still requires explicit workspace consent.
            // The durable receipt must still match the original caller payload.
            let wire = (retain_workspace_trust && ecosystem::connections_active(&row)).then(|| {
                let mut outgoing = params.clone();
                outgoing["agentConnections"] = row["specialist"]["servers"].clone();
                outgoing
            });
            let result = self
                .recover(&session, Some((id, params)), retain_workspace_trust, wire)
                .await;
            if let Err(error) = &result {
                self.record_recovery_failure(&session, error)?;
            }
            return result;
        }
        ensure!(
            row["lifecycle"] == "connected" && row["state"]["current"] == true,
            "Session state is not current; recover before issuing commands"
        );
        if operation == "agentControl" {
            ensure!(
                row["specialist"].is_null() || !living_agents::branching(&params),
                "Start a new specialist session to review its access"
            );
            living_agents::validate(&row, &params)?;
            let _reference = if living_agents::branching(&params) {
                Some(storage_cleanup::workspace_reference()?)
            } else {
                None
            };
            if living_agents::launches(&params) || living_agents::branching(&params) {
                projects::check_session(&row).await?;
            }
            return self
                .dispatch(id, operation, params.clone(), session, None)
                .await;
        }
        // Attachments travel as verified private files read by the worker; the journal keeps
        // IDs only.
        let images = match params.get("attachments") {
            Some(ids) => {
                ensure!(
                    operation == "turn",
                    "Attachments can be added to a new task, not to steering or other actions"
                );
                Some(attachments::for_turn(
                    &lascoria_runtime::state_dir(),
                    session,
                    ids,
                )?)
            }
            None => None,
        };
        // R15: the Project goal and folder notes go to Muse once, with the first plain task
        // of the session (or of a new applied revision). Shortcut skills cannot carry a note,
        // so the brief waits for the next plain task.
        let brief = if operation == "turn" && replacement.is_none() {
            row.get("projectContext")
                .filter(|context| {
                    context["revision"] != row["projectBriefed"]
                        && !params["text"].as_str().unwrap_or("").starts_with('/')
                })
                .and_then(|_| projects::working_context(&row))
                .and_then(|context| projects::brief(&context))
        } else {
            None
        };
        let browser_prompt = if let Some(check) = params.get("browserCheck") {
            ensure!(
                operation == "turn" && replacement.is_none() && images.is_none(),
                "Start browser verification as a separate task"
            );
            Some(browser::prompt(&self.db, &row, check).await?)
        } else {
            None
        };
        if replacement.is_none() && images.is_none() && brief.is_none() && browser_prompt.is_none()
        {
            return self
                .dispatch(id, operation, params.clone(), session, None)
                .await;
        }
        let mut wire = params.clone();
        let fields = wire.as_object_mut().unwrap();
        fields.remove("projectRevision");
        fields.remove("attachments");
        if let Some(prompt) = browser_prompt {
            fields.insert("text".into(), json!(prompt));
            fields.insert(
                "browserCheck".into(),
                json!(params["browserCheck"]["linkedTabId"].is_null()),
            );
        }
        if let Some(items) = &images {
            let of = |kind: &str| {
                items
                    .iter()
                    .filter(|item| item["kind"] == kind)
                    .cloned()
                    .collect::<Vec<_>>()
            };
            let (pictures, videos, texts) = (of("image"), of("video"), of("text"));
            // Muse 1.4.10 accepts a video only for Meta models; anything else fails the task
            // after the upload, so refuse before handing Muse any bytes.
            if let Some(provider) = row["state"]["modelRoute"]["providerId"].as_str() {
                ensure!(
                    videos.is_empty() || provider == "meta",
                    "This session's model cannot read videos: Muse supports video only with Meta models. Remove the video, or start a session with a Meta model."
                );
            }
            // A video reaches Muse's own session store before the task that refers to it.
            // Each chunk is its own bounded worker call with a stable identity, so a resent
            // task finds the chunks Muse already holds instead of storing them twice.
            for video in &videos {
                self.upload_video(session, video).await?;
            }
            if !pictures.is_empty() {
                wire["images"] = json!(pictures);
            }
            if !videos.is_empty() {
                wire["videos"] = json!(videos);
            }
            if !texts.is_empty() {
                wire["files"] = json!(texts);
            }
        }
        if let Some(project) = &replacement {
            // Durable intent before dispatch: the confirmed context stays authoritative until
            // the native turn receipt confirms the replacement.
            row["projectContextPending"] = json!({"revision":project["revision"],"requestId":id,"status":"requested","project":project});
            self.save(&row)?;
            wire["workspaceRoots"] = projects::root_paths(project);
            wire["projectNote"] = json!(projects::change_note(project));
        } else if let Some(brief) = &brief {
            wire["projectNote"] = json!(brief);
        }
        // Once the pending context is saved, the cleanup reference scan protects it.
        drop(project_reference);
        let result = self
            .dispatch(id, operation, params.clone(), session, Some(wire))
            .await;
        if replacement.is_some() {
            projects::settle_pending(&self.db.lock().unwrap(), session)?;
        }
        if let Ok(command) = &result
            && ["applied", "accepted"].contains(&command["status"].as_str().unwrap_or(""))
            && (brief.is_some() || replacement.is_some())
        {
            // The note for this revision reached Muse; do not repeat it with later tasks.
            let database = self.db.lock().unwrap();
            if let Some(mut current) = database.get("sessions", session)? {
                current["projectBriefed"] = current["projectContext"]["revision"].clone();
                database.put("sessions", session, &current)?;
            }
        }
        if let Ok(command) = &result
            && ["applied", "accepted"].contains(&command["status"].as_str().unwrap_or(""))
        {
            attachments::sent(
                &lascoria_runtime::state_dir(),
                session,
                &params["attachments"],
            );
        }
        result
    }
    /// Send one staged video to Muse with `media/upload`, in chunks the worker reads from the
    /// verified file itself, so no video bytes cross the supervisor's control channel.
    async fn upload_video(&mut self, session: &str, video: &Value) -> Result<()> {
        let bytes = video["bytes"].as_u64().context("Video size missing")?;
        let count = bytes.div_ceil(attachments::VIDEO_CHUNK_BYTES).max(1);
        for index in 0..count {
            let worker = self
                .workers
                .get_mut(session)
                .context("Muse is unavailable for this session")?;
            let id = Uuid::now_v7().to_string();
            let response = worker
                .call(json!({"id":id,"commandId":id,"operation":"mediaUpload","params":{"sessionId":session,"path":video["path"],"sha256":video["sha256"],"bytes":bytes,"mediaType":video["mediaType"],"uploadId":video["uploadId"],"chunkIndex":index,"chunkCount":count,"chunkBytes":attachments::VIDEO_CHUNK_BYTES}}))
                .await
                .context("The video could not be handed to Muse; send the task again")?;
            if let Some(error) = response.get("error") {
                bail!(
                    "The video could not be handed to Muse: {}",
                    error["message"].as_str().unwrap_or("unknown error")
                );
            }
        }
        Ok(())
    }
    async fn stop(&mut self) {
        for (_, mut worker) in self.workers.drain() {
            worker.stop().await;
        }
    }
}

struct Call {
    request: Value,
    response: oneshot::Sender<Result<Value>>,
    delivered: oneshot::Receiver<()>,
    enqueued: Instant,
}
async fn connection(
    stream: lascoria_runtime::platform::Stream,
    token: String,
    sender: mpsc::Sender<Call>,
    db: SharedDb,
    metrics: Arc<Mutex<metrics::Metrics>>,
    auth: Arc<tokio::sync::Mutex<auth::Auth>>,
    policy: Arc<peer::Policy>,
) -> Result<()> {
    lascoria_runtime::platform::check_peer(&stream)?;
    // Identify the connecting program before reading any request (finding F1).
    // Classification may hash an executable the first time it connects; keep that file I/O
    // off the async workers that serve every other connection.
    let peer_pid = lascoria_runtime::platform::peer_pid(&stream).ok().flatten();
    let executable =
        peer_pid.and_then(|pid| lascoria_runtime::platform::process_executable(pid).ok());
    let enforced = policy.enforced();
    let peer_class = tokio::task::spawn_blocking(move || {
        let class = policy.classify(executable)?;
        if class == peer::Peer::Desktop {
            peer::check_desktop_signature(peer_pid)?;
        }
        if class == peer::Peer::Desktop
            && let Some(pid) = peer_pid
            && let Some(reason) = lascoria_runtime::platform::process_interference(pid)
                .map_err(|_| anyhow::anyhow!("Only the Lascoria app can control its background service"))?
        {
            bail!("Only the Lascoria app can control its background service; this copy was refused because {reason}");
        }
        Ok(class)
    })
    .await?;
    let mut framed = Framed::new(stream, LinesCodec::new_with_max_length(65536));
    let (delivered_tx, delivered_rx) = oneshot::channel();
    let mut started = None;
    let response: Result<Value> = async {
        let line = timeout(Duration::from_secs(5), framed.next())
            .await?
            .context("Request missing")??;
        let request: Value = serde_json::from_str(&line)?;
        ensure!(
            request["version"] == 1
                && request["token"]
                    .as_str()
                    .is_some_and(|presented| peer::same_secret(presented, &token)),
            "Invalid version or authentication"
        );
        let peer_class = peer_class?;
        peer::authorise(
            peer_class,
            request["operation"].as_str().context("Operation required")?,
        )?;
        if request["operation"].as_str().is_some_and(|op| op.starts_with("studio/")) {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Studio requires the desktop app");
        }
        if request["operation"]=="workspace/operations"{
            ensure!(!enforced||peer_class==peer::Peer::Desktop,"Operations requires the desktop app");
            return timeout(Duration::from_secs(18),operations::handle(&db,&request["params"])).await.context("Operations timed out")?;
        }
        if request["operation"]=="workspace/ship"{
            ensure!(!enforced||peer_class==peer::Peer::Desktop,"Delivery requires the desktop app");
            let params=&request["params"];
            if matches!(params["action"].as_str(),Some("map"|"compare"|"conflict"|"checks"|"jobs"|"log"|"artifacts"|"history")){
                let session=params["sessionId"].as_str().context("Session required")?;
                let full=db.lock().unwrap().get("sessions",session)?.context("Unknown session")?;
                let row=workspace::scoped(&full,params["folderId"].as_str())?;
                return timeout(Duration::from_secs(52),ship::handle(&db,&row,params,"")).await.context("Delivery check timed out")?;
            }
        }
        if peer_class == peer::Peer::RelayHelper && enforced {
            // Every helper operation names the helper's own session (relay_mcp sets it from
            // argv); bind that session to the Muse host Lascoria started for it.
            relay_identity::verify(
                request["params"]["sessionId"].as_str().context("Session required")?,
                request["relayCapability"].as_str(),
                peer_pid,
                std::process::id(),
                lascoria_runtime::platform::parent_pid,
            )?;
        }
        if let Some(operation) = request["operation"].as_str().filter(|op| op.starts_with("computer/")) {
            let required = if matches!(operation, "computer/observe" | "computer/press") { peer::Peer::RelayHelper } else { peer::Peer::Desktop };
            ensure!(peer_class == required, "A bound Lascoria desktop or Muse tool is required");
            return computer_use::handle(&db, operation, &request["params"]).await;
        }
        if request["operation"] == "browser/linkedAgent" {
            ensure!(!enforced || peer_class == peer::Peer::RelayHelper, "Session helper required");
            return linked_browser::agent(&db, request["params"]["sessionId"].as_str().context("Session required")?).await;
        }
        if let Some(operation) = request["operation"].as_str().filter(|op| op.starts_with("browser/linked")) {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop browser confirmation required");
            return linked_browser::desktop(&db, operation, &request["params"]);
        }
        if let Some(operation @ ("browser/projectCheckList" | "browser/projectCheckRemove" | "browser/projectCheckPromote" | "browser/projectCheckPrepare" | "browser/projectCheckResult" | "browser/projectCheckCancel" | "browser/projectCheckStatus" | "browser/projectCheckExportPreview" | "browser/projectCheckExport")) =
            request["operation"].as_str()
        {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop browser confirmation required");
            return project_browser_checks::handle(&db, operation, &request["params"]).await;
        }
        if let Some(operation @ ("browser/reproductionSnapshots" | "browser/reproductionVerifiedResult")) =
            request["operation"].as_str()
        {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop browser confirmation required");
            return if operation == "browser/reproductionSnapshots" {
                browser_snapshot::prepare(&db, &request["params"]).await
            } else {
                browser_snapshot::record(&db, &request["params"])
            };
        }
        if let Some(operation @ ("browser/reproductionSave" | "browser/reproductionList" | "browser/reproductionCompare" | "browser/reproductionResult")) =
            request["operation"].as_str()
        {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop browser confirmation required");
            return browser_reproduction::handle(&db, operation, &request["params"]);
        }
        if request["operation"] == "relay/toolsListed" {
            ensure!(!enforced || peer_class == peer::Peer::RelayHelper, "Relay helper required");
            let session = request["params"]["sessionId"].as_str().context("Session required")?;
            let db = db.lock().unwrap();
            let mut row = db.get("sessions", session)?.context("Unknown session")?;
            relay_identity::mark_listed(session, row["generation"].as_u64().context("Generation missing")?,
                request["relayCapability"].as_str(), peer_pid)?;
            if row["state"]["relayToolsAvailable"] != true {
                row["state"]["relayToolsAvailable"] = json!(true);
                db.put("sessions", session, &row)?;
            }
            return Ok(json!({}));
        }
        started = Some(Instant::now());
        if request["operation"] == "account/status" { return auth.lock().await.status().await; }
        if request["operation"] == "diagnostics" { return Ok(metrics.lock().unwrap().snapshot()); }
        // The cached account observation: no host, session lane or model request involved.
        if request["operation"] == "usage/latest" { return Ok(usage::latest()); }
        if request["operation"] == "usage/history" { return tokio::task::spawn_blocking(move || insights::request(&db,request["params"].clone())).await?; }
        if let Some(operation @ ("browser/screenshotAdd" | "browser/screenshotList" | "browser/screenshotRead" | "browser/screenshotRemove")) =
            request["operation"].as_str()
        {
            let operation = operation.to_owned();
            return tokio::task::spawn_blocking(move || {
                screenshots::handle(&db, &operation, &request["params"], &request["id"])
            }).await?;
        }
        // Snapshot reads bypass session command lanes, including during recovery.
        if request["operation"] == "status" {
            let db = db.lock().unwrap();
            // While updates wait to be saved the version does not move, so send the full
            // snapshot with its storage warning rather than "unchanged".
            let storage = unsaved::report();
            if storage.is_none() && request["params"]["since"].as_str().is_some_and(|version| version == db.version()) {
                return Ok(json!({"unchanged":true,"version":db.version(),"pid":std::process::id()}));
            }
            let relay = relay::snapshot(&db)?;
            return Ok(json!({"pid":std::process::id(),"version":db.version(),"appVersion":env!("CARGO_PKG_VERSION"),"features":FEATURES,"relayUnread":relay["unread"],"relayConnections":relay["connections"],"sessions":session_names::list(&db)?,"commands":db.recent_commands(100)?,"storage":storage,"dataRecovery":data::recovery(&db)?}));
        }
        // R7 support report: counts and states only, previewed before anything is saved.
        if request["operation"] == "support/preview" || request["operation"] == "support/save" {
            let operation = request["operation"].as_str().unwrap().to_owned();
            let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
            let id = request["id"].as_str().context("Request ID required")?.to_owned();
            let extra = if operation == "support/preview" {
                // A failed account read is itself useful: report the route as unknown.
                let account = auth.lock().await.status().await.unwrap_or(Value::Null);
                json!({"features":FEATURES,"metrics":metrics.lock().unwrap().snapshot(),"account":account})
            } else {
                Value::Null
            };
            let db = db.clone();
            return tokio::task::spawn_blocking(move || {
                let root = lascoria_runtime::state_dir();
                if operation == "support/preview" {
                    support::preview(&db.lock().unwrap(), &root, &extra, &id)
                } else {
                    support::save(&root, &params)
                }
            })
            .await?;
        }
        // Decision credentials and paid-request identities never enter the Muse command journal.
        if request["operation"].as_str().is_some_and(|op|op.starts_with("decision/")) {
            return decisions::handle(db.clone(),request["operation"].as_str().unwrap(),&request["params"],request["id"].as_str().context("Request ID required")?).await;
        }
        if let Some(operation @ ("storage/scan" | "storage/clean")) = request["operation"].as_str() {
            return storage_cleanup::handle(
                db.clone(), lascoria_runtime::state_dir(), operation, &request["params"],
            ).await;
        }
        // Data lifecycle work is file I/O under the journal lock; keep it off async workers.
        if request["operation"].as_str().is_some_and(|op| op.starts_with("data/")) {
            let operation = request["operation"].as_str().unwrap().to_owned();
            let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
            let id = request["id"].as_str().context("Request ID required")?.to_owned();
            let db = db.clone();
            return timeout(
                Duration::from_secs(280),
                tokio::task::spawn_blocking(move || {
                    let root = lascoria_runtime::state_dir();
                    let _workspace_reference = if operation == "data/restore" {
                        Some(storage_cleanup::workspace_reference()?)
                    } else {
                        None
                    };
                    data::handle(&db.lock().unwrap(), &root, &operation, &params, &id)
                }),
            )
            .await
            .context("Data operation is still running; refresh before retrying")??;
        }
        if request["operation"].as_str().is_some_and(|op| op.starts_with("attachment/")) {
            let operation = request["operation"].as_str().unwrap().to_owned();
            let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
            if operation == "attachment/begin" {
                // Staging needs a live session, which also bounds how many staging folders exist.
                let row = db.lock().unwrap().get("sessions", params["sessionId"].as_str().unwrap_or_default())?;
                ensure!(
                    row.is_some_and(|r| r["lifecycle"] != "archived"),
                    "Attachments can be added only to an open session"
                );
            }
            return tokio::task::spawn_blocking(move || {
                attachments::handle(&lascoria_runtime::state_dir(), &operation, &params)
            })
            .await?;
        }
        if request["operation"] == "search" {
            return search::run(&db.lock().unwrap(), &request["params"]);
        }
        if request["operation"]=="workspace/outcome" {
            return mission::outcome::handle(&db.lock().unwrap(),&request["params"]);
        }
        if request["operation"] == "project/list" {
            return Ok(json!({"projects":projects::list(&db.lock().unwrap())?}));
        }
        if request["operation"] == "project/save" {
            let _workspace_reference = storage_cleanup::workspace_reference()?;
            return projects::save_request(db.clone(), request["params"].clone(), request["id"].as_str().context("Request ID required")?.to_string()).await;
        }
        if request["operation"] == "session/rename" {
            return session_names::rename(&db.lock().unwrap(), &request["params"], request["id"].as_str().context("Request ID required")?);
        }
        if let Some(operation @ ("architecture/memory" | "architecture/save")) = request["operation"].as_str() {
            return architecture::memory(&db.lock().unwrap(), &request["params"], operation == "architecture/save");
        }
        if request["operation"] == "architecture/knowledge" {
            if request["params"]["action"] == "visit" {
                return timeout(Duration::from_secs(12), architecture::visit(&db, &request["params"])).await
                    .context("Map comparison timed out")?;
            }
            return architecture::knowledge(&db.lock().unwrap(), &request["params"]);
        }
        if request["operation"] == "creative/job" {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop confirmation required");
            return creative::job::handle(&db, &request["params"]).await;
        }
        if request["operation"] == "creative/assets" {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop confirmation required");
            return timeout(Duration::from_secs(12), creative::handle(&db, &request["params"])).await.context("Media check timed out. Refresh the list.")?;
        }
        if request["operation"] == "architecture/source" {
            return timeout(Duration::from_secs(12), architecture::source(&db, &request["params"])).await
                .context("Source read timed out")?;
        }
        if request["operation"].as_str().is_some_and(|op|op.starts_with("agent/")) || request["params"].get("specialist").is_some(){
            ensure!(!enforced || peer_class==peer::Peer::Desktop,"Desktop required");
            ensure!(request["id"].as_str().is_some_and(|s|!s.is_empty()&&s.len()<=100&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"-_.".contains(&b))),"Request ID required");
        }
        if request["operation"] == "architecture/intelligence" {
            ensure!(!enforced || peer_class == peer::Peer::Desktop, "Desktop required");
            return timeout(Duration::from_secs(15), architecture::intelligence::explore(&db, &request["params"])).await
                .context("Project scan timed out. Try fewer folders.")?;
        }
        if request["operation"] == "architecture/read" {
            return timeout(Duration::from_secs(12), architecture::read(&db, &request["params"])).await
                .context("Architecture scan timed out")?;
        }
        if request["operation"] == "workspace/overlap" {
            return timeout(Duration::from_secs(15), coordination::overlaps(&db)).await
                .context("The overlap observation timed out")?;
        }
        if request["operation"] == "mission/alternativeGet" {
            return timeout(Duration::from_secs(25), mission::alternatives::read(&db, &request["params"]))
                .await.context("The comparison took too long. Refresh it.")?;
        }
        if request["operation"] == "mission/get" {
            return timeout(Duration::from_secs(25), mission::handle(
                &db, "mission/get", &request["params"],
                request["id"].as_str().context("Mission request identity required")?,
            )).await.context("Mission evidence check timed out")?;
        }
        if request["operation"].as_str().is_some_and(|op| op.starts_with("handoff/")) {
            return timeout(Duration::from_secs(28), coordination::handoff(
                &db, request["operation"].as_str().unwrap(), &request["params"],
                request["id"].as_str().context("Request ID required")?,
            )).await.context("The handoff could not be checked in time")?;
        }
        // Delivery status may ask a remote and GitHub (bounded); it must not hold the command lane.
        if request["operation"] == "workspace/delivery" {
            let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
            let session = params["sessionId"].as_str().context("Session required")?;
            let full = db.lock().unwrap().get("sessions", session)?.context("Unknown session")?;
            let row = workspace::scoped(&full, params["folderId"].as_str())?;
            if let Some(path) = row["workspace"].as_str() {
                ensure!(
                    std::path::Path::new(path).is_dir(),
                    "This session's folder is no longer there: {path}. Put it back, or start a new session for its new location"
                );
            }
            return timeout(Duration::from_secs(55), delivery::status(&db, &row, &params))
                .await
                .context("Checking delivery status timed out; try again")?;
        }
        // Review metadata is a bounded journal snapshot, not a session command.
        // A session row can be visible before its command lane is admitted.
        if request["operation"] == "review/list" {
            let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
            ensure!(params.is_object(), "Params must be an object");
            let id = request["id"].as_str().context("Request ID required")?;
            ensure!(
                !id.is_empty() && id.len() <= 100 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
                "Invalid request ID"
            );
            return review::handle(db.clone(), "review/list", &params, id).await;
        }
        let (tx, rx) = oneshot::channel();
        sender
            .try_send(Call {
                request,
                response: tx,
                delivered: delivered_rx,
                enqueued: Instant::now(),
            })
            .context("Lascoria is busy. Try again in a moment")?;
        timeout(Duration::from_secs(60), rx).await??
    }
    .await;
    let failed = response.is_err();
    let payload = match response {
        Ok(result) => json!({"version":1,"result":result}),
        Err(error) => json!({"version":1,"error":unsaved::user_message(&error)}),
    };
    let payload = payload.to_string();
    if let Some(started) = started {
        metrics.lock().unwrap().record(
            started.elapsed().as_secs_f64() * 1000.0,
            failed,
            payload.len(),
        );
    }
    timeout(Duration::from_secs(5), framed.send(payload)).await??;
    let _ = delivered_tx.send(());
    Ok(())
}

fn main() -> Result<()> {
    // A terminal helper must never write to the desktop startup report.
    #[cfg(windows)]
    lascoria_runtime::process::workspace_helper()?;
    let args: Vec<_> = std::env::args().collect();
    if args.get(1).is_some_and(|arg| arg == "--relay-mcp") {
        ensure!(
            args.len() == 3,
            "Local relay helper requires exactly one session identity"
        );
        return tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(relay_mcp::run(&args[2]));
    }
    // R7: a startup failure is written where the desktop app can read and explain it, since
    // the app starts this process without a console.
    let started = supervisor_main();
    let note = lascoria_runtime::state_dir().join("startup-error.json");
    match &started {
        Ok(()) => {}
        Err(error) => {
            let message = unsaved::user_message(error);
            if let Ok(mut file) = lascoria_runtime::platform::private_file(&note, true) {
                use std::io::Write;
                let _ = file.write_all(
                    json!({"message":message.chars().take(500).collect::<String>(),"atMillis":db::now_ms() as u64})
                        .to_string()
                        .as_bytes(),
                );
            }
        }
    }
    started
}

#[tokio::main]
async fn supervisor_main() -> Result<()> {
    let directory = lascoria_runtime::state_dir();
    lascoria_runtime::platform::private_dir(&directory)?;
    let lock = lascoria_runtime::platform::private_file(&directory.join("owner.lock"), false)?;
    lock.try_lock_exclusive()
        .context("Another supervisor owns this state directory")?;
    let database_path = directory.join("state.sqlite");
    let database_file = lascoria_runtime::platform::private_file(&database_path, false)?;
    drop(database_file);
    // A staged restore is applied only here: under the owner lock, before any reader, worker or client.
    if let Some(outcome) = data::apply_pending_restore(&directory, &database_path)? {
        eprintln!("Data restore: {}", outcome["status"]);
    }
    let mut journal = data::open_or_recover(&directory, &database_path)?;
    journal.2 = insights::Recorder::start(&directory);
    let db = Arc::new(Mutex::new(journal));
    {
        let db = db.lock().unwrap();
        for mut command in db.commands_matching(
            "json_extract(value,'$.operation') IN ('workspace/run','workspace/push','workspace/pullRequest') AND json_extract(value,'$.status')='running'",
            &[],
        )? {
            command["status"] = json!("outcomeUnknown");
            command["result"]["outcome"] = json!("interrupted");
            if command["operation"] != "workspace/run" {
                command["error"] = json!({"message":"Lascoria stopped before this finished. Check the remote before trying again"});
            }
            db.put("commands", command["id"].as_str().unwrap(), &command)?;
        }
        for mut row in db.all("sessions")? {
            if row["lifecycle"] == "archived" {
                if storage_cleanup::missing_archived_checkout(&directory, &row) {
                    row["workspaceDiscarded"] = json!(true);
                    db.put(
                        "sessions",
                        row["id"].as_str().context("Session ID missing")?,
                        &row,
                    )?;
                }
                continue;
            }
            let id = row["id"].as_str().unwrap().to_string();
            db.interrupt(
                &id,
                row["generation"].as_u64().unwrap(),
                json!({"kind":"supervisorRestart"}),
            )?;
        }
    }
    let socket_path = directory.join(if cfg!(windows) {
        "ipc.json"
    } else {
        "supervisor.sock"
    });
    let mut listener = lascoria_runtime::platform::Listener::bind(&directory)?;
    let _ = fs::remove_file(directory.join("startup-error.json"));
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let mut token_file = lascoria_runtime::platform::private_file(&directory.join("token"), true)?;
    use std::io::Write;
    token_file.write_all(token.as_bytes())?;
    token_file.sync_all()?;
    let script = env::var_os("SCH_WORKER")
        .map(PathBuf::from)
        .unwrap_or_else(|| lascoria_runtime::worker("worker.js"));
    let node = lascoria_runtime::node().to_string_lossy().into_owned();
    let (sender, mut requests) = mpsc::channel::<Call>(16);
    let permits = Arc::new(Semaphore::new(16));
    let broker = Arc::new(tokio::sync::Mutex::new(None));
    let make_actor = |target| Actor {
        started_session: None,
        db: db.clone(),
        workers: HashMap::new(),
        node: node.clone(),
        script: script.clone(),
        broker: broker.clone(),
        target,
    };
    // Account probing runs in the monitor; IPC readiness must not wait on a locked vault.
    // The ready gate remains closed until authentication has actually been observed.
    let account = auth::Auth::new(db.clone())?;
    let account_ready = account.ready.clone();
    let account = Arc::new(tokio::sync::Mutex::new(account));
    let monitor_account = account.clone();
    let account_monitor = tokio::spawn(async move {
        let mut timer = interval(Duration::from_secs(30));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let _ = monitor_account.lock().await.status().await;
        }
    });
    // R10 background triage: idle until the user enables it for a provider and workspace.
    let retention = tokio::spawn(operations::retention(db.clone()));
    let triage = tokio::spawn(decisions::triage_loop(db.clone()));
    // R7: retry session updates that a full disk refused, so a session never stays stale.
    let unsaved_db = db.clone();
    let unsaved_retry = tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if unsaved::report().is_some() {
                unsaved::flush(&unsaved_db.lock().unwrap());
            }
        }
    });
    let global = Lane::new(make_actor(None));
    let lanes = Arc::new(Mutex::new(HashMap::new()));
    for row in db.lock().unwrap().all("sessions")? {
        let id = row["id"].as_str().unwrap().to_owned();
        lanes
            .lock()
            .unwrap()
            .insert(id.clone(), Lane::new(make_actor(Some(id))));
    }
    // Includes work whose IPC client has disconnected. No unbounded detached tasks.
    let work_permits = Arc::new(Semaphore::new(16));
    let searches = Arc::new(Semaphore::new(1));
    let mut tasks = JoinSet::new();
    let mut in_flight = std::collections::HashSet::new();
    let term = lascoria_runtime::platform::terminate_signal();
    tokio::pin!(term);
    let mut tick = interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    println!("{}", json!({"pid":std::process::id(),"socket":socket_path}));
    let metrics = Arc::new(Mutex::new(metrics::Metrics::new()));
    let accept_metrics = metrics.clone();
    let accept_db = db.clone();
    let accept_account = account.clone();
    let policy = Arc::new(peer::Policy::from_env()?);
    if policy.enforced() {
        eprintln!("IPC: control bound to the desktop app");
    }
    let accept_task = tokio::spawn(async move {
        while let Ok(stream) = listener.accept().await {
            if let Ok(permit) = permits.clone().try_acquire_owned() {
                let sender = sender.clone();
                let token = token.clone();
                let db = accept_db.clone();
                let metrics = accept_metrics.clone();
                let account = accept_account.clone();
                let policy = policy.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    if let Err(error) =
                        connection(stream, token, sender, db, metrics, account, policy).await
                    {
                        eprintln!("IPC: {error}");
                    }
                });
            }
        }
    });
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
            _ = &mut term => break,
            Some(done) = tasks.join_next(), if !tasks.is_empty() => {
                match done {
                    Ok(Some(id)) => { in_flight.remove(&id); }
                    Ok(None) => {}
                    Err(error) => { eprintln!("Session task failed: {error}"); break; }
                }
            }
            _ = tick.tick() => {
                if !account_ready.load(std::sync::atomic::Ordering::SeqCst) { continue; }
                let candidates: Vec<_> = {
                    let Ok(ids) = db.lock().unwrap().recoverable_session_ids() else {
                        // A failed maintenance read must not tear down healthy hosts.
                        continue;
                    };
                    let lanes = lanes.lock().unwrap();
                    ids.iter().filter_map(|id| lanes.get(id).cloned()).collect()
                };
                for lane in candidates {
                    if tasks.len() >= 16 || lane.admission.available_permits() < 4 { continue; }
                    let Ok(mut actor) = lane.actor.try_lock_owned() else { continue };
                    let Ok(permit) = work_permits.clone().try_acquire_owned() else { break };
                    tasks.spawn(async move {
                        let _permit = permit;
                        if let Err(error) = actor.recovery_tick().await { eprintln!("Recovery: {error}"); }
                        None::<String>
                    });
                }
            }
            Some(call) = requests.recv() => {
                if call.request["operation"].as_str().is_some_and(|op| op.starts_with("account/")) {
                    let operation = call.request["operation"].as_str().unwrap();
                    if let Err(error) = auth::validate(operation, &call.request["params"]) {
                        let _ = call.response.send(Err(error)); continue;
                    }
                    if let Err(error) = account.lock().await.validate_transition(operation) {
                        let _ = call.response.send(Err(error)); continue;
                    }
                    if operation == "account/logout"
                        && let Err(error) = account.lock().await.prepare_logout() {
                        let _ = call.response.send(Err(error)); continue;
                    }
                    let changes_route = account.lock().await.changes_route(operation);
                    if changes_route {
                        // Account changes are barriers. Never journal secret-bearing requests.
                        while let Some(done) = tasks.join_next().await {
                            if let Ok(Some(id)) = done { in_flight.remove(&id); }
                        }
                        account_ready.store(false, std::sync::atomic::Ordering::SeqCst);
                        studio::runtime::stop_all().await;
                        let actors: Vec<_> = lanes.lock().unwrap().values().cloned().collect();
                        let mut stopping = JoinSet::new();
                        for lane in actors { stopping.spawn(async move { lane.actor.lock().await.stop().await; }); }
                        while let Some(result) = stopping.join_next().await { if let Err(error) = result { eprintln!("Account host drain failed: {error}"); } }
                        if let Some(broker) = broker.lock().await.take() { broker.stop().await; }
                        mission::autonomy::disarm_all();
                        // Usage observed for the previous account must not show for the next.
                        usage::clear(db::now_ms() as u64);
                        let database = db.lock().unwrap();
                        for mut row in database.all("sessions")? {
                            if row["lifecycle"] != "archived" { row["attempts"] = json!(0); database.put("sessions", row["id"].as_str().unwrap(), &row)?; }
                        }
                    }
                    let operation = call.request["operation"].as_str().unwrap();
                    let result = account.lock().await.handle(operation, call.request["params"].clone()).await;
                    let _ = call.response.send(result);
                    continue;
                }
                if call.request["operation"] == "stop" {
                    // A shutdown is a barrier: finish admitted work before validating affected sessions.
                    while let Some(done) = tasks.join_next().await {
                        if let Ok(Some(id)) = done { in_flight.remove(&id); }
                    }
                    let result = global.actor.lock().await.handle(call.request).await;
                    let stop = result.as_ref().is_ok_and(|value| value["stopping"] == true);
                    let _ = call.response.send(result);
                    if stop { let _ = timeout(Duration::from_secs(5), call.delivered).await; break; }
                    continue;
                }
                if ((call.request["operation"]=="agentControl" && !living_agents::safety_action(&call.request["params"])) || ["start", "turn", "steer", "resume", "setModel", "setEffort", "permissionPreflight", "setPermissionProfile", "setApprovalMode", "browserSetupStart", "compact", "answer", "decide", "relay/deliver", "relay/workspaceTrust", "mission/launch", "mission/plan", "mission/advance", "mission/review", "mission/alternativeStart", "mission/alternativeLaunch"].iter().any(|op| call.request["operation"] == *op) || (call.request["operation"] == "mission/control" && matches!(call.request["params"]["action"].as_str(),Some("start" | "resume"))))
                    && !account_ready.load(std::sync::atomic::Ordering::SeqCst) {
                    let _ = call.response.send(Err(anyhow::anyhow!("Sign in or reconnect your Muse account before continuing")));
                    continue;
                }
                let id = call.request["id"].as_str().map(str::to_owned);
                if id.as_ref().is_some_and(|id| in_flight.contains(id)) {
                    let _ = call.response.send(Err(anyhow::anyhow!("Request ID already in flight; retry after completion")));
                    continue;
                }
                let Ok(permit) = work_permits.clone().try_acquire_owned() else {
                    let _ = call.response.send(Err(anyhow::anyhow!("Lascoria is busy. Try again in a moment")));
                    continue;
                };
                if tasks.len() >= 16 {
                    let _ = call.response.send(Err(anyhow::anyhow!("Lascoria is busy. Try again in a moment")));
                    continue;
                }
                if let Some(id) = &id { in_flight.insert(id.clone()); }
                if call.request["operation"].as_str().is_some_and(|op|op.starts_with("agent/")) {
                    let db=db.clone();
                    tasks.spawn(async move {
                        let _permit=permit;
                        let result=ecosystem::handle(db,call.request).await;
                        let _=call.response.send(result);
                        id
                    });
                    continue;
                }
                let target = (!matches!(call.request["operation"].as_str(), Some("start" | "mission/alternativeStart")))
                    .then(|| call.request["params"]["sessionId"].as_str()).flatten();
                let lane = if let Some(target) = target {
                    let lane = lanes.lock().unwrap().get(target).cloned();
                    let Some(lane) = lane else {
                        if let Some(id) = &id { in_flight.remove(id); }
                        let _ = call.response.send(Err(anyhow::anyhow!("Unknown session or session admission still in progress; refresh status")));
                        continue;
                    };
                    lane
                } else { global.clone() };
                // Read-only searches verify generation and notebook state after ranking.
                // Keep slow scans out of the terminal/input queue, but drain them for logout.
                if call.request["operation"] == "studio/recall" {
                    let db = db.clone();
                    let slot = searches.clone().try_acquire_owned();
                    tasks.spawn(async move {
                        let _permit = permit;
                        let result = match slot {
                            Ok(_slot) => timeout(Duration::from_secs(15), architecture::recall(&db, &call.request["params"])).await
                                .unwrap_or_else(|_| Err(anyhow::anyhow!("Search timed out. Try again."))),
                            Err(_) => Err(anyhow::anyhow!("Another search is running. Try again in a moment.")),
                        };
                        let _ = call.response.send(result);
                        id
                    });
                    continue;
                }
                // Keep control of an existing shell while a host or Git operation is busy.
                // Launch, save, release and insertion stay ordered with session mutations.
                let action = call.request["params"]["action"].as_str();
                let terminal = call.request["operation"] == "studio/runtime"
                    && matches!(action, Some("read" | "input" | "stop" | "resize" | "resources"));
                let reading = call.request["operation"] == "studio/edit" && matches!(action, Some("open" | "check"));
                if terminal || reading {
                    let db = db.clone();
                    tasks.spawn(async move {
                        let _permit = permit;
                        let params = &call.request["params"];
                        let result = if terminal {
                            let _io = lane.terminal.lock().await;
                            if call.response.is_closed() { return id; }
                            studio::runtime::handle(&db, params).await
                        } else {
                            timeout(Duration::from_secs(12),studio::handle(&db, params)).await
                                .unwrap_or_else(|_|Err(anyhow::anyhow!("File read timed out")))
                        };
                        let _ = call.response.send(result);
                        id
                    });
                    continue;
                }
                let Ok(lane_permit) = lane.admission.clone().try_acquire_owned() else {
                    if let Some(id) = &id { in_flight.remove(id); }
                    let _ = call.response.send(Err(anyhow::anyhow!("Session request queue full")));
                    continue;
                };
                // Link in receive order before spawning: executor polling order is not FIFO.
                let (finished, next) = oneshot::channel();
                let predecessor = lane.tail.lock().unwrap().replace(next);
                let lanes = lanes.clone();
                let metrics = metrics.clone();
                tasks.spawn(async move {
                    let _permit = permit;
                    let _lane_permit = lane_permit;
                    let _finished = finished; // Dropping also releases the next waiter after a panic.
                    if let Some(predecessor) = predecessor { let _ = predecessor.await; }
                    let mut actor = lane.actor.lock().await;
                    if call.response.is_closed() { return id; }
                    metrics.lock().unwrap().record_queue(call.enqueued.elapsed().as_secs_f64() * 1000.0);
                    let starting = matches!(call.request["operation"].as_str(), Some("start" | "mission/alternativeStart"));
                    let result = actor.handle(call.request).await;
                    // Start admission is serialized; hand ownership to a dedicated lane before replying.
                    if starting {
                        let workers = std::mem::take(&mut actor.workers);
                        for (session, worker) in workers {
                            let next = Actor {
                                started_session: None,
                                db: actor.db.clone(), workers: HashMap::from([(session.clone(), worker)]),
                                node: actor.node.clone(), script: actor.script.clone(), broker: actor.broker.clone(),
                                target: Some(session.clone()),
                            };
                            lanes.lock().unwrap().insert(session, Lane::new(next));
                        }
                    }
                    if starting || actor.started_session.is_some() {
                        // Failed starts also need a lane for explicit recovery.
                        if let Some(session) = actor.started_session.take()
                            && actor.row(&session).is_ok() {
                                lanes.lock().unwrap().entry(session.clone()).or_insert_with(|| Lane::new(Actor {
                                    started_session: None,
                                    db: actor.db.clone(), workers: HashMap::new(), node: actor.node.clone(),
                                    script: actor.script.clone(), broker: actor.broker.clone(), target: Some(session),
                                }));
                        }
                    }
                    let _ = call.response.send(result);
                    id
                });
            }

        }
    }
    // Refuse queued mutations while retaining read-only status during a storage-blocked drain.
    drop(requests);
    while let Some(done) = tasks.join_next().await {
        if let Err(error) = done {
            eprintln!("Drain session task: {error}");
        }
    }
    studio::runtime::stop_all().await;
    let actors: Vec<_> = lanes.lock().unwrap().values().cloned().collect();
    for lane in actors {
        lane.actor.lock().await.stop().await;
    }
    global.actor.lock().await.stop().await;
    if let Some(broker) = broker.lock().await.take() {
        broker.stop().await;
    }
    account_monitor.abort();
    retention.abort();
    triage.abort();
    unsaved_retry.abort();
    // Storage may fail after the initial stop check, including while workers checkpoint.
    // Keep the ownership lock and bounded volatile state until it lands; an updater cannot
    // replace these resources while this writer remains alive. Status reads stay available.
    let mut delay = 1u64;
    while unsaved::ensure_saved(&db.lock().unwrap()).is_err() {
        tokio::time::sleep(Duration::from_secs(delay)).await;
        delay = (delay * 2).min(30);
    }
    accept_task.abort();
    let _ = account_monitor.await;
    account.lock().await.stop().await;
    fs::remove_file(socket_path)?;
    drop(lock);
    Ok(())
}
