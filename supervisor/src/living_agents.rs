//! A branch has a new session identity but shares the source folder. Never
//! duplicate worktree ownership, access grants, approvals or pending decisions.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use uuid::Uuid;

pub static ADMISSION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
        "branchSource":{"sessionId":source["id"],"turnId":command["params"]["target"],"kind":if fork {"fork"}else{"side"}},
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
