//! Ephemeral window observation. A bound desktop owns the capture grant, and the
//! bound MCP helper can only ask for a frame in its own current Muse turn.
use crate::SharedDb;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, oneshot};
use uuid::Uuid;

const DESKTOP_LEASE: Duration = Duration::from_secs(12);
const OBSERVATION_TIMEOUT: Duration = Duration::from_secs(14);
const MAX_FRAME: usize = 60_000;
static BROKER: LazyLock<Broker> = LazyLock::new(Broker::default);

#[derive(Default)]
struct Broker {
    slot: Mutex<Option<Share>>,
    changed: Notify,
}

struct Share {
    lease: Uuid,
    session: String,
    generation: u64,
    seen: Instant,
    interacts: bool,
    observed: Option<(Uuid, String, Instant)>,
    pending: Option<Work>,
}

struct Work {
    id: Uuid,
    turn: String,
    taken: bool,
    action: Option<Action>,
    reply: oneshot::Sender<Value>,
}

struct Action {
    label: String,
    permission_key: String,
}

impl Broker {
    fn lock(&self) -> Result<MutexGuard<'_, Option<Share>>> {
        let mut slot = self
            .slot
            .lock()
            .map_err(|_| anyhow::anyhow!("Window sharing is unavailable"))?;
        if slot
            .as_ref()
            .is_some_and(|share| share.seen.elapsed() >= DESKTOP_LEASE)
        {
            slot.take();
        }
        Ok(slot)
    }
}

fn field<'a>(params: &'a Value, key: &str) -> Result<&'a str> {
    params[key]
        .as_str()
        .with_context(|| format!("Missing {key}"))
}

fn live_session(db: &SharedDb, share: &Share) -> Result<Value> {
    let store = db.lock().unwrap();
    let mut row = store
        .get("sessions", &share.session)?
        .context("The shared session ended")?;
    ensure!(
        row["generation"] == share.generation
            && row["state"]["current"] == true
            && row["lifecycle"] != "archived",
        "The session changed. Share the window again."
    );
    Ok(row["state"].take())
}

fn action_key(state: &Value) -> Result<&str> {
    let permissions = &state["permissions"];
    let profile = permissions["permissionState"]["profileId"].as_str();
    ensure!(
        permissions["current"] == true
            && matches!(profile, Some(":ask-me" | ":auto-review" | ":unrestricted"))
            && (profile == Some(":unrestricted")
                || permissions["approvalMode"]["mode"] != "allowAll"),
        "Current Session permissions do not authorise desktop actions"
    );
    field(permissions, "key")
}

fn lease(params: &Value) -> Result<Uuid> {
    Ok(Uuid::parse_str(field(params, "lease")?)?)
}

fn bound(slot: &mut Option<Share>, lease: Uuid) -> Result<&mut Share> {
    slot.as_mut()
        .filter(|share| share.lease == lease)
        .context("Window sharing ended")
}

pub async fn handle(db: &SharedDb, operation: &str, params: &Value) -> Result<Value> {
    match operation {
        "computer/open" => {
            let share = Share {
                lease: lease(params)?,
                session: Uuid::parse_str(field(params, "sessionId")?)?.to_string(),
                generation: params["generation"]
                    .as_u64()
                    .context("Missing session generation")?,
                seen: Instant::now(),
                interacts: params["interacts"] == true,
                observed: None,
                pending: None,
            };
            let mut slot = BROKER.lock()?;
            ensure!(slot.is_none(), "Stop sharing the current window first");
            live_session(db, &share)?;
            *slot = Some(share);
            Ok(json!({}))
        }
        "computer/close" => {
            let lease = lease(params)?;
            let mut slot = BROKER.lock()?;
            if slot.as_ref().is_some_and(|share| share.lease == lease) {
                slot.take();
                BROKER.changed.notify_waiters();
            }
            Ok(json!({}))
        }
        "computer/next" => {
            let lease = lease(params)?;
            let deadline = tokio::time::sleep(Duration::from_secs(4));
            tokio::pin!(deadline);
            loop {
                let notified = BROKER.changed.notified();
                {
                    let mut slot = BROKER.lock()?;
                    let share = bound(&mut slot, lease)?;
                    let state = live_session(db, share)?;
                    share.seen = Instant::now();
                    if let Some(pending) = &mut share.pending
                        && !pending.taken
                        && !pending.reply.is_closed()
                        && state["activeTurnId"] == pending.turn
                    {
                        if let Some(action) = &pending.action
                            && action_key(&state).ok() != Some(&action.permission_key)
                        {
                            share.pending.take();
                            return Ok(json!({}));
                        }
                        pending.taken = true;
                        return Ok(match &pending.action {
                            Some(action) => json!({"observation":pending.id,"button":action.label}),
                            None => json!({"observation":pending.id}),
                        });
                    }
                }
                tokio::select! {
                    () = &mut deadline => return Ok(json!({})),
                    () = notified => {},
                }
            }
        }
        "computer/frame" | "computer/actionResult" => {
            let mut slot = BROKER.lock()?;
            let share = bound(&mut slot, lease(params)?)?;
            let observation = Uuid::parse_str(field(params, "observation")?)?;
            let state = live_session(db, share)?;
            ensure!(
                share.pending.as_ref().is_some_and(|p| p.taken
                    && p.id == observation
                    && state["activeTurnId"] == p.turn
                    && p.action.is_some() == (operation == "computer/actionResult")),
                "The observation expired"
            );
            let result = if operation == "computer/actionResult" {
                let success = params["success"]
                    .as_bool()
                    .context("Missing action result")?;
                json!({"pressed":success, "receipt":observation, "message": if success {
                    "The window accepted the button press. Observe again to verify the outcome."
                } else {
                    "The button press could not be confirmed. Observe before taking any further action."
                }})
            } else {
                let data = field(params, "jpeg")?;
                ensure!(
                    data.starts_with("/9j/")
                        && data.len().is_multiple_of(4)
                        && data.len() <= MAX_FRAME
                        && data
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)),
                    "Window screenshot exceeds its transport budget"
                );
                share.observed = Some((
                    observation,
                    field(&state, "activeTurnId")?.to_owned(),
                    Instant::now(),
                ));
                json!({"jpeg":data,"observation":observation,"interacts":share.interacts})
            };
            if let Some(pending) = share.pending.take() {
                crate::insights::receipt(
                    &db.lock().unwrap(),
                    &share.session,
                    Some(&pending.turn),
                    observation,
                    if pending.action.is_some() {
                        "Press button"
                    } else {
                        "Observe window"
                    },
                    if result["pressed"] == false {
                        "failed"
                    } else {
                        "completed"
                    },
                );
                let _ = pending.reply.send(result);
            }
            Ok(json!({}))
        }
        "computer/observe" | "computer/press" => {
            let session = field(params, "sessionId")?;
            let (reply, result) = oneshot::channel();
            let id = Uuid::new_v4();
            {
                let mut slot = BROKER.lock()?;
                let share = slot
                    .as_mut()
                    .filter(|share| share.session == session)
                    .context("No window is shared with this Muse session")?;
                let state = live_session(db, share)?;
                let turn = field(&state, "activeTurnId")
                    .context("No current Muse turn")?
                    .to_owned();
                ensure!(
                    share.pending.as_ref().is_none_or(|p| p.reply.is_closed()),
                    "A window observation is already in progress"
                );
                let action = if operation == "computer/press" {
                    ensure!(
                        share.interacts,
                        "The user shared this window for observation only"
                    );
                    let key = action_key(&state)?.to_owned();
                    let label = field(params, "button")?.trim();
                    ensure!(
                        !label.is_empty()
                            && label.len() <= 160
                            && !label.chars().any(char::is_control),
                        "Supply the exact button label"
                    );
                    let observed = Uuid::parse_str(field(params, "observationId")?)?;
                    ensure!(
                        share
                            .observed
                            .as_ref()
                            .is_some_and(|(id, recorded_turn, time)| *id == observed
                                && *recorded_turn == turn
                                && time.elapsed() < Duration::from_secs(120)),
                        "Observe the shared window again before acting"
                    );
                    // Spend this observation before dispatch. Even if the reply is lost,
                    // the same authorisation cannot issue a second button press.
                    share.observed.take();
                    Some(Action {
                        label: label.to_owned(),
                        permission_key: key,
                    })
                } else {
                    share.observed.take();
                    None
                };
                share.pending = Some(Work {
                    id,
                    turn,
                    taken: false,
                    action,
                    reply,
                });
                BROKER.changed.notify_one();
            }
            tokio::time::timeout(OBSERVATION_TIMEOUT, result)
                .await
                .context(
                    "Window request timed out. Observe the current state before acting again.",
                )?
                .context("Window sharing ended or Session permissions changed")
        }
        _ => bail!("Unknown Computer Use operation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use std::{path::Path, sync::Arc};

    #[tokio::test]
    async fn observation_cannot_cross_sessions_turns_or_revoked_shares() -> Result<()> {
        let session = Uuid::new_v4();
        let lease = Uuid::new_v4();
        let db = Arc::new(Mutex::new(Db::open(Path::new(":memory:"))?));
        let params = json!({"lease":lease,"sessionId":session,"generation":1,"interacts":true});
        let original = json!({"generation":1,"lifecycle":"live","state":{"current":true,
            "activeTurnId":"turn-one","permissions":{"current":true,"approvalMode":{"mode":"onRequest"},
            "permissionState":{"profileId":":ask-me"},"key":"ask"}}});
        db.lock()
            .unwrap()
            .put("sessions", &session.to_string(), &original)?;
        handle(&db, "computer/open", &params).await?;
        assert!(
            handle(
                &db,
                "computer/observe",
                &json!({"sessionId":Uuid::new_v4()})
            )
            .await
            .is_err()
        );

        let observe = handle(&db, "computer/observe", &params);
        let desktop = async {
            let next = handle(&db, "computer/next", &params).await?;
            let frame = json!({"lease":lease,"observation":next["observation"],"jpeg":"/9j/2Q=="});
            let mut changed = original.clone();
            changed["state"]["activeTurnId"] = json!("turn-two");
            db.lock()
                .unwrap()
                .put("sessions", &session.to_string(), &changed)?;
            assert!(handle(&db, "computer/frame", &frame).await.is_err());
            handle(&db, "computer/close", &params).await?;
            assert!(handle(&db, "computer/frame", &frame).await.is_err());
            Ok::<_, anyhow::Error>(())
        };
        let (result, desktop) = tokio::join!(observe, desktop);
        desktop?;
        assert!(result.is_err());

        handle(&db, "computer/open", &params).await?;
        let observe = handle(&db, "computer/observe", &params);
        let desktop = async {
            let next = handle(&db, "computer/next", &params).await?;
            let frame = json!({"lease":lease,"observation":next["observation"],"jpeg":"/9j/2Q=="});
            handle(&db, "computer/frame", &frame).await?;
            assert!(handle(&db, "computer/frame", &frame).await.is_err());
            Ok::<_, anyhow::Error>(())
        };
        let (result, desktop) = tokio::join!(observe, desktop);
        desktop?;
        let result = result?;
        assert_eq!(result["jpeg"], "/9j/2Q==");
        let press =
            json!({"sessionId":session,"observationId":result["observation"],"button":"Apply"});
        let agent = handle(&db, "computer/press", &press);
        let desktop = async {
            let next = handle(&db, "computer/next", &params).await?;
            assert_eq!(next["button"], "Apply");
            let result = json!({"lease":lease,"observation":next["observation"],"success":true});
            handle(&db, "computer/actionResult", &result).await?;
            assert!(handle(&db, "computer/actionResult", &result).await.is_err());
            Ok::<_, anyhow::Error>(())
        };
        let (result, desktop) = tokio::join!(agent, desktop);
        desktop?;
        assert_eq!(result?["pressed"], true);
        assert!(handle(&db, "computer/press", &press).await.is_err());
        handle(&db, "computer/close", &params).await?;
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn unsafe_or_unavailable_permission_changes_fail_closed() {
    for (profile, mode, current, authorised) in [
        (":read-only", "onRequest", true, false),
        (":ask-me", "allowAll", true, false),
        (":ask-me", "onRequest", true, true),
        (":ask-me", "onRequest", false, false),
        (":auto-review", "onRequest", true, true),
        (":unrestricted", "allowAll", true, true),
    ] {
        let value = json!({"permissions":{"current":current,"approvalMode":{"mode":mode},
            "permissionState":{"profileId":profile},"key":"example"}});
        assert_eq!(action_key(&value).is_ok(), authorised, "{profile} {mode}");
    }
}
