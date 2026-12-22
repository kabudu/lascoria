//! A branch has a new session identity but shares the source folder. Never
//! duplicate worktree ownership, access grants, approvals or pending decisions.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::db::Db;
use std::sync::atomic::{AtomicUsize, Ordering};

// One supervisor serves one database. The caller holds its DB lock across
// counting and reserving. No lock spans the SDK call or the ownership handoff.
static RESERVED: AtomicUsize = AtomicUsize::new(0);
pub struct Slot(());
impl Drop for Slot {
    fn drop(&mut self) {
        RESERVED.fetch_sub(1, Ordering::SeqCst);
    }
}
pub fn reserve(db: &Db) -> Result<Slot> {
    let reserved = i64::try_from(RESERVED.load(Ordering::SeqCst))?;
    let (total,open):(i64,i64)=db.0.query_row("SELECT count(*),count(*) FILTER (WHERE json_extract(value,'$.lifecycle') IS NOT 'archived') FROM sessions",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    ensure!(
        open + reserved < 10,
        "You can have 10 open sessions. Archive a session you have finished, then start this one"
    );
    ensure!(
        total + reserved < 100,
        "Lascoria keeps up to 100 sessions, including archived ones. Remove archived sessions in Data & backups, then start this one"
    );
    RESERVED.fetch_add(1, Ordering::SeqCst);
    Ok(Slot(()))
}

pub fn safety_action(p: &Value) -> bool {
    matches!(
        p["action"].as_str(),
        Some(
            "task/stop"
                | "workflow/cancel"
                | "workflow/pause"
                | "subagent/stop"
                | "subagent/interrupt"
                | "subagent/close"
                | "turn/unqueue"
                | "recap/cancel"
                | "goal/pause"
                | "goal/clear"
        )
    )
}

// Record the verified identity even if the child cannot be registered.
// A duplicate or ambiguous handoff must never cause another fork on retry.
pub fn persist_branch(db: &Db, command: &mut Value) -> Result<Option<String>> {
    let session = command["sessionId"]
        .as_str()
        .context("Missing source session")?;
    let id = command["id"]
        .as_str()
        .context("Missing branch request")?
        .to_owned();
    let attempt = (|| -> Result<String> {
        let source = db
            .get("sessions", session)?
            .context("Source session unavailable")?;
        let branch = branch_row(&source, command)?;
        let child = branch["id"].as_str().context("Missing branch id")?;
        let tx = db.0.unchecked_transaction()?;
        ensure!(
            db.get("sessions", child)?.is_none(),
            "Conversation already exists"
        );
        db.put("sessions", child, &branch)?;
        db.put("commands", &id, command)?;
        tx.commit()?;
        Ok(child.to_owned())
    })();
    match attempt {
        Ok(child) => Ok(Some(child)),
        Err(_) => {
            command["status"] = json!("outcomeUnknown");
            command["error"] = json!({"message":"Muse created a conversation but registration was not confirmed. Check the command receipt before trying again."});
            db.put("commands", &id, command)?;
            Ok(None)
        }
    }
}

pub fn branching(params: &Value) -> bool {
    matches!(
        params["action"].as_str(),
        Some("session/fork" | "session/sideChat")
    )
}

pub fn launches(params: &Value) -> bool {
    matches!(
        params["action"].as_str(),
        Some(
            "turn/start"
                | "goal/set"
                | "goal/resume"
                | "goal/edit"
                | "subagent/sendMessage"
                | "subagent/followupTask"
                | "subagent/resume"
                | "subagent/reopen"
                | "workflow/resume"
                | "workflow/childControl"
        )
    )
}

pub fn validate(row: &Value, params: &Value) -> Result<()> {
    ensure!(
        row["generation"].as_u64().is_some() && params["generation"] == row["generation"],
        "Session reconnected. Review the latest state before acting."
    );
    let fields = params.as_object().context("Expected an agent action")?;
    ensure!(
        fields.iter().all(|(key, value)| {
            matches!(
                key.as_str(),
                "sessionId"
                    | "action"
                    | "generation"
                    | "expected"
                    | "target"
                    | "choice"
                    | "attempt"
                    | "childId"
                    | "text"
            ) && (value.is_null()
                || value.is_u64()
                || value
                    .as_str()
                    .is_some_and(|s| s.len() <= if key == "text" { 16000 } else { 512 }))
        }),
        "Unexpected agent action details"
    );
    if branching(params) {
        ensure!(
            if params["action"] == "session/fork" {
                params["target"].as_str().is_some_and(|s| !s.is_empty())
            } else {
                params["target"].is_null()
            },
            "Only a fork can name a source turn"
        );
        ensure!(
            row["durability"] == "durable" && row["projectContextPending"].is_null(),
            "Finish reconnecting or applying project changes before branching"
        );
        ensure!(
            row["managedWorkspace"].is_null()
                && row["managedWorkspaces"]
                    .as_array()
                    .is_none_or(Vec::is_empty),
            "This task owns an isolated working tree. Use Explore alternatives for independent changes."
        );
    }
    Ok(())
}

pub fn branch_row(source: &Value, command: &Value) -> Result<Value> {
    let result = &command["result"];
    let id = result["branchId"]
        .as_str()
        .context("Missing conversation identity")?;
    ensure!(
        Uuid::parse_str(id).is_ok()
            && source["id"] != id
            && result["workspace"] == source["workspace"],
        "Unexpected conversation identity or folder"
    );
    let fork = command["params"]["action"] == "session/fork";
    let label = if fork { "Fork" } else { "Side chat" };
    let name = source["displayName"]
        .as_str()
        .or(source["initialName"].as_str())
        .unwrap_or("Conversation");
    let initial_name = format!("{label} · {:.48} · {}", name, &id[id.len() - 6..]);
    let mut row = json!({"id":id,"workspace":source["workspace"],"initialName":initial_name,
        "branchSource":{"sessionId":source["id"],"turnId":if fork {command["params"]["target"].clone()} else {Value::Null},"kind":if fork {"fork"}else{"side"}},
        "generation":0,"durability":"durable","lifecycle":"interrupted","attempts":0,
        "interruptions":[],"state":{"current":false}});
    if let Some(context) = source.get("projectContext") {
        row["projectContext"] = context.clone();
    }
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn branch_is_a_reference_without_ownership_or_grants() {
        let mut source = json!({"id":"parent","workspace":"root","generation":3,"durability":"durable","projectContext":{"id":"p"},"state":{"relayWorkspaceTrusted":true,"approvals":[1]}});
        let request = json!({"generation":3,"action":"session/fork","target":"t"});
        validate(&source, &request).unwrap();
        let mut command =
            json!({"params":request,"result":{"branchId":Uuid::now_v7(),"workspace":"root"}});
        let child = branch_row(&source, &command).unwrap();
        assert_eq!(child["branchSource"]["turnId"], "t");
        assert_eq!(child["projectContext"]["id"], "p");
        assert_eq!(child["state"], json!({"current":false}));
        command["result"]["workspace"] = json!("other");
        assert!(branch_row(&source, &command).is_err());
        source["managedWorkspace"] = json!({"path":"root"});
        assert!(validate(&source, &request).is_err());
    }
    #[test]
    fn rejects_stale_actions_and_extra_arguments() {
        let row = json!({"generation":2});
        assert!(validate(&row, &json!({"generation":1,"action":"goal/set"})).is_err());
        assert!(
            validate(
                &row,
                &json!({"generation":2,"action":"turn/start","input":[]})
            )
            .is_err()
        );
        assert!(launches(&json!({"action":"turn/start"})));
    }
}

#[test]
fn uncertain_registration_preserves_receipt_without_overwriting_a_session() -> Result<()> {
    let db = Db::open(std::path::Path::new(":memory:"))?;
    let id = Uuid::now_v7().to_string();
    db.put(
        "sessions",
        "parent",
        &json!({"id":"parent","workspace":"a"}),
    )?;
    db.put("sessions", &id, &json!({"id":id,"workspace":"b"}))?;
    let mut command = json!({"id":"request","sessionId":"parent","params":{"action":"session/sideChat"},"result":{"branchId":id,"workspace":"a"},"status":"sending"});
    db.put("commands", "request", &command)?;
    assert!(persist_branch(&db, &mut command)?.is_none());
    assert_eq!(db.get("sessions", &id)?.unwrap()["workspace"], "b");
    assert_eq!(
        db.get("commands", "request")?.unwrap()["status"],
        "outcomeUnknown"
    );
    assert_eq!(command["result"]["branchId"], id);
    assert!(
        validate(
            &json!({"generation":1}),
            &json!({"generation":1,"action":"session/sideChat","target":"t"})
        )
        .is_err()
    );
    assert!(safety_action(&json!({"action":"turn/unqueue"})));
    assert!(!safety_action(&json!({"action":"turn/start"})));
    Ok(())
}
