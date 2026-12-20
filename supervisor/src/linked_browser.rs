//! One ephemeral, user-armed browser check. The relay helper can request a
//! click but only the desktop can approve it and publish a browser receipt.
use crate::SharedDb;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{sync::Mutex, time::Instant};
use tokio::time::{Duration, sleep};
use uuid::Uuid;

const VIEW_LEASE: Duration = Duration::from_secs(8);
const APPROVAL_LEASE: Duration = Duration::from_secs(45);
static RUN: Mutex<Option<Run>> = Mutex::new(None);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    link_id: Uuid,
    session_id: String,
    source_turn_id: String,
    artifact_id: String,
    url: String,
    button: String,
    expected: String,
}

#[derive(PartialEq)]
enum Phase {
    Ready,
    Armed,
    Pending(Uuid),
    Approved(Uuid),
    Finished(Uuid, Outcome),
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Matched,
    NotMatched,
    Unavailable,
    Denied,
}

impl Outcome {
    fn wire(self) -> &'static str {
        match self {
            Self::Matched => "matched",
            Self::NotMatched => "notMatched",
            Self::Unavailable => "unavailable",
            Self::Denied => "denied",
        }
    }
}

struct Run {
    binding: Binding,
    viewed: Instant,
    created: Instant,
    deadline: Option<Instant>,
    phase: Phase,
}

fn access() -> Result<std::sync::MutexGuard<'static, Option<Run>>> {
    RUN.lock()
        .map_err(|_| anyhow::anyhow!("Linked browser check is unavailable"))
}

fn live(slot: &mut Option<Run>) -> Result<&mut Run> {
    if slot.as_ref().is_some_and(|run| {
        let lease = if matches!(run.phase, Phase::Ready | Phase::Armed) {
            Duration::from_secs(25)
        } else {
            VIEW_LEASE
        };
        run.viewed.elapsed() >= lease || run.created.elapsed() >= Duration::from_secs(100)
    }) {
        slot.take();
    }
    slot.as_mut().context("The linked browser check ended")
}

fn active_check(db: &SharedDb, run: &Run) -> Result<Option<String>> {
    let store = db.lock().unwrap();
    let row = store
        .get("sessions", &run.binding.session_id)?
        .context("Session unavailable")?;
    let active = row["state"]["activeTurnId"].as_str();
    let Some(turn) = active else { return Ok(None) };
    let found = row["browserChecks"].as_array().is_some_and(|checks| {
        checks.iter().any(|check| {
            check["turnId"] == turn
                && check["linkedTabId"]
                    .as_str()
                    .and_then(|id| Uuid::parse_str(id).ok())
                    == Some(run.binding.link_id)
                && check["artifactId"] == run.binding.artifact_id
        })
    });
    Ok((found && row["state"]["current"] == true).then(|| turn.to_owned()))
}

pub fn arm(session_id: &str, check: &Value) -> Result<()> {
    let mut slot = access()?;
    let run = live(&mut slot)?;
    ensure!(
        run.phase == Phase::Ready
            && run.binding.session_id == session_id
            && check["url"] == run.binding.url
            && check["sourceTurnId"] == run.binding.source_turn_id
            && check["artifactId"] == run.binding.artifact_id
            && check["linkedTabId"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                == Some(run.binding.link_id),
        "Capture a new revision and link the preview again"
    );
    run.phase = Phase::Armed;
    Ok(())
}

pub fn desktop(db: &SharedDb, operation: &str, params: &Value) -> Result<Value> {
    let mut slot = access()?;
    if operation == "browser/linkedBind" {
        let binding: Binding = serde_json::from_value(params.clone())?;
        for label in [&binding.button, &binding.expected] {
            ensure!(
                !label.is_empty()
                    && label.trim() == label
                    && label.len() <= 160
                    && !label.chars().any(char::is_control),
                "Enter a button label and expected text of up to 160 bytes each"
            );
        }
        crate::browser::preview(&binding.url)?;
        *slot = Some(Run {
            binding,
            viewed: Instant::now(),
            created: Instant::now(),
            deadline: None,
            phase: Phase::Ready,
        });
        return Ok(json!({}));
    }
    let id = Uuid::parse_str(params["linkId"].as_str().context("Linked tab required")?)?;
    if operation == "browser/linkedEnd" {
        if slot.as_ref().is_some_and(|run| run.binding.link_id == id) {
            slot.take();
        }
        return Ok(json!({}));
    }
    let run = live(&mut slot)?;
    ensure!(
        run.binding.link_id == id,
        "The linked browser check changed"
    );
    if operation == "browser/linkedPoll" {
        run.viewed = Instant::now();
        return Ok(match run.phase {
            Phase::Pending(id)
                if run
                    .deadline
                    .is_some_and(|deadline| Instant::now() < deadline) =>
            {
                json!({"requestId":id,"button":run.binding.button,"expected":run.binding.expected})
            }
            Phase::Finished(_, outcome) => json!({"outcome":outcome.wire()}),
            _ => json!({}),
        });
    }
    let request = Uuid::parse_str(
        params["requestId"]
            .as_str()
            .context("Browser action identity required")?,
    )?;
    let turn = active_check(db, run)?.context("The browser check is no longer running")?;
    ensure!(
        run.deadline
            .is_some_and(|deadline| Instant::now() < deadline),
        "This browser action expired"
    );
    match operation {
        "browser/linkedApprove" => {
            ensure!(
                run.phase == Phase::Pending(request),
                "This click request expired or was already handled"
            );
            let approve = params["approve"]
                .as_bool()
                .context("Choose whether to approve the click")?;
            crate::insights::receipt(
                &db.lock().unwrap(),
                &run.binding.session_id,
                Some(&turn),
                request,
                "Preview permission",
                if approve { "approved" } else { "denied" },
            );
            run.phase = if approve {
                // Reserve enough time for the browser to return its one-shot result.
                run.deadline = Some(Instant::now() + Duration::from_secs(7));
                Phase::Approved(request)
            } else {
                Phase::Finished(request, Outcome::Denied)
            };
            Ok(
                json!({"button":run.binding.button,"expected":run.binding.expected,"url":run.binding.url}),
            )
        }
        "browser/linkedResult" => {
            ensure!(
                run.phase == Phase::Approved(request),
                "The browser action is no longer current"
            );
            let outcome: Outcome = serde_json::from_value(params["outcome"].clone())?;
            ensure!(outcome != Outcome::Denied, "Invalid browser observation");
            let store = db.lock().unwrap();
            // Re-read under the journal lock so this receipt cannot overwrite a newer projection.
            let mut row = store
                .get("sessions", &run.binding.session_id)?
                .context("Session unavailable")?;
            ensure!(
                row["state"]["activeTurnId"] == turn && row["state"]["current"] == true,
                "The browser check is no longer running"
            );
            let check = row["browserChecks"]
                .as_array_mut()
                .and_then(|checks| checks.iter_mut().find(|check| check["turnId"] == turn))
                .context("Captured browser check unavailable")?;
            check["observation"] = json!({"outcome":outcome.wire(),"button":run.binding.button,"expected":run.binding.expected});
            store.put("sessions", &run.binding.session_id, &row)?;
            crate::insights::receipt(
                &store,
                &run.binding.session_id,
                Some(&turn),
                request,
                "Check preview",
                if outcome == Outcome::Matched {
                    "completed"
                } else {
                    "failed"
                },
            );
            run.phase = Phase::Finished(request, outcome);
            Ok(json!({}))
        }
        _ => bail!("Unsupported linked browser operation"),
    }
}

pub async fn agent(db: &SharedDb, session: &str) -> Result<Value> {
    let request = Uuid::new_v4();
    // The native turn acknowledgement and its projection can arrive in either order.
    for attempt in 0..=20 {
        {
            let mut slot = access()?;
            let run = live(&mut slot)?;
            ensure!(
                run.binding.session_id == session && run.phase == Phase::Armed,
                "No unused browser check is linked to this task"
            );
            if active_check(db, run)?.is_some() {
                run.phase = Phase::Pending(request);
                run.deadline = Some(Instant::now() + APPROVAL_LEASE);
                break;
            }
        }
        ensure!(attempt < 20, "No active browser verification for this link");
        sleep(Duration::from_millis(100)).await;
    }
    loop {
        {
            let mut slot = access()?;
            let run = live(&mut slot)?;
            ensure!(
                run.binding.session_id == session,
                "The linked browser check changed"
            );
            match run.phase {
                Phase::Finished(id, outcome) if id == request => {
                    return Ok(json!({"outcome":outcome.wire()}));
                }
                Phase::Pending(id) | Phase::Approved(id) if id == request => {
                    if run
                        .deadline
                        .is_none_or(|deadline| Instant::now() >= deadline)
                    {
                        slot.take();
                        bail!("Browser check ended or timed out. Do not repeat the click.");
                    }
                }
                _ => bail!("The linked browser check changed"),
            }
        }
        sleep(Duration::from_millis(200)).await;
    }
}
