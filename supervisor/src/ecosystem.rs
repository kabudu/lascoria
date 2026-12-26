//! Reviewed, local equipment for new Muse sessions. Never restore a trust grant
//! by restoring an earlier library revision. Active sessions use a frozen binding.
use crate::db::{Db, now_ms};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;
pub mod catalog;
mod connection;

const KEY: &str = "agent-library-v1";
const HISTORY: usize = 6;

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Library {
    profiles: Vec<Profile>,
    skills: Vec<Skill>,
    servers: Vec<Server>,
    teams: Vec<Team>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Profile {
    id: Uuid,
    name: String,
    project: String,
    instructions: String,
    model: String,
    effort: String,
    permission: String,
    skills: Vec<Uuid>,
    servers: Vec<Uuid>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Skill {
    id: Uuid,
    name: String,
    project: String,
    text: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Server {
    id: Uuid,
    name: String,
    project: String,
    url: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Team {
    id: Uuid,
    name: String,
    project: String,
    goal: String,
    criteria: String,
    steps: Vec<Step>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    profile: Uuid,
    task: String,
}
fn text(s: &str, limit: usize, optional: bool) -> Result<()> {
    ensure!(
        (optional || !s.trim().is_empty())
            && s.len() <= limit
            && !s
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')),
        "Review blank fields, unsupported characters or long instructions (limit {limit} bytes)"
    );
    Ok(())
}
fn scoped(owner: &str, project: &str) -> bool {
    owner.is_empty() || owner == project
}
impl Library {
    fn check(&self, db: &Db) -> Result<()> {
        ensure!(
            self.profiles.len() <= 48
                && self.skills.len() <= 64
                && self.servers.len() <= 24
                && self.teams.len() <= 24,
            "Remove unused items before adding more"
        );
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        let mut item = |kind: &str, id: Uuid, name: &str, project: &str| -> Result<()> {
            text(name, 72, false)?;
            ensure!(
                name.trim() == name
                    && !name.chars().any(char::is_control)
                    && ids.insert(id)
                    && names.insert((kind.to_owned(), name.to_lowercase(), project.to_owned())),
                "Choose a distinct name within this scope"
            );
            if !project.is_empty() {
                ensure!(
                    Uuid::parse_str(project).is_ok()
                        && db
                            .get("presentation", &format!("project:{project}"))?
                            .is_some(),
                    "Choose an existing project"
                );
            }
            Ok(())
        };
        for s in &self.skills {
            item("skill", s.id, &s.name, &s.project)?;
            text(&s.text, 4000, false)?
        }
        for s in &self.servers {
            item("server", s.id, &s.name, &s.project)?;
            connection::url(&s.url)?;
        }
        for p in &self.profiles {
            item("profile", p.id, &p.name, &p.project)?;
            text(&p.instructions, 4000, false)?;
            ensure!(
                matches!(
                    p.permission.as_str(),
                    ":read-only" | ":ask-me" | ":auto-review" | ":unrestricted"
                ),
                "Unknown permission mode"
            );
            ensure!(
                p.model.len() <= 100
                    && p.model
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
                    && matches!(
                        p.effort.as_str(),
                        "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
                    ),
                "Review model and effort"
            );
            ensure!(
                p.skills.len() <= 8
                    && p.servers.len() <= 4
                    && p.skills
                        .iter()
                        .chain(&p.servers)
                        .collect::<HashSet<_>>()
                        .len()
                        == p.skills.len() + p.servers.len(),
                "Choose up to eight distinct skills and four connections"
            );
            self.equipment(p)?;
        }
        for t in &self.teams {
            item("team", t.id, &t.name, &t.project)?;
            text(&t.goal, 1500, true)?;
            text(&t.criteria, 1500, true)?;
            ensure!(
                (1..=8).contains(&t.steps.len()),
                "A workflow needs one to eight steps"
            );
            for s in &t.steps {
                text(&s.task, 1500, false)?;
                ensure!(
                    self.profiles
                        .iter()
                        .any(|p| p.id == s.profile && scoped(&p.project, &t.project)),
                    "A team still uses this specialist or it belongs to another project"
                );
            }
        }
        Ok(())
    }
    fn equipment(&self, p: &Profile) -> Result<Value> {
        let mut prompt = p.instructions.trim().to_owned();
        for id in &p.skills {
            let s = self
                .skills
                .iter()
                .find(|s| s.id == *id && scoped(&s.project, &p.project))
                .context("Remove the unavailable skill from this specialist first")?;
            prompt.push_str(&format!("\n\n{}\n{}", s.name, s.text.trim()));
        }
        text(&prompt, 8000, false)?;
        let mut servers = json!({});
        for id in &p.servers {
            let s = self
                .servers
                .iter()
                .find(|s| s.id == *id && scoped(&s.project, &p.project))
                .context("Remove the unavailable connection from this specialist first")?;
            connection::url(&s.url)?;
            servers[format!("agent_{}", id.simple())] =
                json!({"transport":"streamableHttp","url":s.url,"mode":"optional"});
        }
        Ok(json!({"instructions":prompt,"servers":servers}))
    }
}

fn current(db: &Db) -> Result<Value> {
    Ok(db
        .get("presentation", KEY)?
        .unwrap_or_else(|| json!({"revision":0,"value":Library::default(),"history":[]})))
}
pub fn library(db: &Db, p: &Value, id: &str) -> Result<Value> {
    let mut old = current(db)?;
    if p["action"] == "launch" {
        old.as_object_mut()
            .context("Missing settings")?
            .remove("history");
        return Ok(old);
    }
    if p["action"] == "read" {
        return Ok(old);
    }
    ensure!(
        p["action"] == "save" && p["confirmed"] == true && !id.is_empty() && id.len() <= 100,
        "Review this change before saving"
    );
    let value = &p["value"];
    ensure!(
        value.to_string().len() <= 44000,
        "Library exceeds 44 KB. Shorten instructions or remove unused entries."
    );
    if old["requestId"] == id {
        ensure!(
            old["value"] == *value,
            "Change already saved with different details"
        );
        return Ok(old);
    }
    ensure!(
        p["revision"] == old["revision"],
        "Settings changed elsewhere. Reload before saving."
    );
    let lib: Library = serde_json::from_value(value.clone()).context("Invalid agent settings")?;
    lib.check(db)?;
    let revision = old["revision"]
        .as_u64()
        .context("Missing settings revision")?
        .checked_add(1)
        .context("Version limit reached")?;
    let mut history = old["history"]
        .take()
        .as_array()
        .cloned()
        .unwrap_or_default();
    if revision > 1 {
        history.insert(
            0,
            json!({"revision":old["revision"],"at":old["at"],"value":old["value"]}),
        );
        history.truncate(HISTORY);
    }
    let next =
        json!({"value":lib,"revision":revision,"history":history,"at":now_ms(),"requestId":id});
    db.put("presentation", KEY, &next)?;
    Ok(next)
}

/// Make the selected profile authoritative. Caller-supplied permissions must
/// exactly match the reviewed choice, including the normal Unrestricted gate.
pub fn bind(db: &Db, params: &Value, project: Option<&Value>) -> Result<Option<(Value, Value)>> {
    let Some(input) = params.get("specialist") else {
        return Ok(None);
    };
    let book = current(db)?;
    ensure!(
        input["confirmed"] == true && book["revision"] == input["revision"],
        "Review the current specialist before starting"
    );
    let lib: Library = serde_json::from_value(book["value"].clone())?;
    let id: Uuid = serde_json::from_value(input["id"].clone()).context("Select a specialist")?;
    let scope = project.and_then(|v| v["id"].as_str()).unwrap_or("");
    let profile = lib
        .profiles
        .iter()
        .find(|p| p.id == id && scoped(&p.project, scope))
        .context("This specialist is not available in this project")?;
    ensure!(
        profile.permission == params["permissionProfile"],
        "Review this specialist’s permission mode"
    );
    let settings = lib.equipment(profile)?;
    let mut label = json!({"id":id,"name":profile.name,"revision":book["revision"],"permission":profile.permission,"skills":profile.skills,"servers":profile.servers,"model":profile.model,"effort":profile.effort});
    ensure!(
        profile.model == params["modelId"].as_str().unwrap_or(""),
        "Review this specialist’s model"
    );
    if let Some(team) = input.get("team") {
        let index = input["step"].as_u64().context("Select a step")? as usize;
        let t = lib
            .teams
            .iter()
            .find(|t| team == &json!(t.id) && scoped(&t.project, scope))
            .context("Review team scope")?;
        ensure!(
            t.steps.get(index).is_some_and(|step| step.profile == id),
            "Review the assigned specialist"
        );
        label["assignment"] = json!({"team":t.id,"name":t.name,"step":index,"task":t.steps[index].task,"goal":t.goal,"criteria":t.criteria});
    }
    label["connections"] = json!(
        lib.servers
            .iter()
            .filter(|s| profile.servers.contains(&s.id))
            .collect::<Vec<_>>()
    );
    label["skillNames"] = json!(
        lib.skills
            .iter()
            .filter(|s| profile.skills.contains(&s.id))
            .map(|s| &s.name)
            .collect::<Vec<_>>()
    );
    label["bytes"] = json!(settings["instructions"].as_str().unwrap_or("").len());
    Ok(Some((label, settings)))
}
pub fn save_binding(db: &Db, session: &str, settings: &Value) -> Result<()> {
    db.put(
        "presentation",
        &format!("agent-binding:{session}"),
        settings,
    )
}
pub fn connections_active(row: &Value) -> bool {
    let (Some(granted), Some(active)) = (
        row["specialist"]["servers"].as_array(),
        row["state"]["agentServers"].as_array(),
    ) else {
        return false;
    };
    !granted.is_empty()
        && active.len() == granted.len()
        && granted.iter().all(|id| {
            id.as_str()
                .and_then(|s| Uuid::parse_str(s).ok())
                .is_some_and(|id| active.contains(&json!(format!("agent_{}", id.simple()))))
        })
}
pub fn wire(db: &Db, session: &str, op: &str, params: &mut Value) -> Result<bool> {
    let Some(map) = params.as_object_mut() else {
        return Ok(false);
    };
    map.remove("agentConfig");
    map.remove("agentInstructions");
    if !matches!(op, "start" | "resume" | "turn") {
        return Ok(false);
    }
    let Some(row) = db.get("sessions", session)? else {
        return Ok(false);
    };
    if row["specialist"].is_null() {
        return Ok(false);
    }
    let config = db
        .get("presentation", &format!("agent-binding:{session}"))?
        .context("Specialist access ended. Start a new session to continue.")?;
    if op != "turn" {
        let selected = map.remove("agentConnections").unwrap_or(Value::Null);
        if selected.is_array() && selected == row["specialist"]["servers"] {
            map.insert("agentConfig".into(), json!({"servers":config["servers"]}));
        }
    } else if row["specialistBriefed"] != true
        && !map
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .starts_with('/')
    {
        map.insert("agentInstructions".into(), config["instructions"].clone());
        return Ok(true);
    }
    Ok(false)
}
pub async fn handle(db: crate::worker::SharedDb, request: Value) -> Result<Value> {
    let id = request["id"].as_str().context("Request ID required")?;
    let p = &request["params"];
    match request["operation"].as_str() {
        Some("agent/library") => {
            tokio::task::spawn_blocking(move || {
                library(
                    &db.lock().unwrap(),
                    &request["params"],
                    request["id"].as_str().unwrap_or_default(),
                )
            })
            .await?
        }
        Some("agent/catalog") => catalog::handle(&db, p, id).await,
        Some("agent/probe") => {
            tokio::time::timeout(std::time::Duration::from_secs(18), connection::probe(p))
                .await
                .context("Connection check timed out")?
        }
        _ => anyhow::bail!("Unknown agent operation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    #[test]
    fn connection_policy_rejects_embedded_secrets_and_ambiguous_destinations() {
        for raw in [
            "http://example.test",
            "https://example.test/#x",
            "https://user@example.test",
            "https://example.test/?x",
            "https://169.254.169.254",
            "file:///tmp/server",
            "https://example.test/\u{202e}test",
        ] {
            assert!(connection::url(raw).is_err());
        }
        for raw in [
            "http://127.0.0.1:8080/mcp",
            "https://example.test/mcp",
            "http://[::1]:8090/mcp",
        ] {
            assert!(connection::url(raw).is_ok());
        }
    }
    #[test]
    fn history_is_bounded_and_launch_never_discloses_old_versions() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let key = Uuid::new_v4();
        for n in 0..10 {
            let mut v = json!(Library::default());
            v["skills"] = json!([{"id":key,"name":"Shared","project":"","text":format!("Revision {n}\r\n\tTest")}]);
            let result = library(
                &db,
                &json!({"action":"save","revision":n,"value":v,"confirmed":true}),
                &format!("save-{n}"),
            )?;
            assert_eq!(result["history"].as_array().unwrap().len(), HISTORY.min(n));
        }
        let b = library(&db, &json!({"action":"launch"}), "read")?;
        assert!(b.get("history").is_none());
        assert_eq!(b["revision"], 10);
        let mut invalid = b["value"].clone();
        invalid["skills"][0]["unexpected"] = json!(true);
        assert!(
            library(
                &db,
                &json!({"action":"save","revision":10,"value":invalid,"confirmed":true}),
                "bad"
            )
            .is_err()
        );
        assert_eq!(current(&db)?["revision"], 10);
        Ok(())
    }
    #[test]
    fn untrusted_commands_cannot_supply_a_binding() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let mut outgoing =
            json!({"agentConfig":{"servers":{"forged":true}},"agentInstructions":"forged"});
        assert!(!wire(&db, "ordinary", "turn", &mut outgoing)?);
        assert_eq!(outgoing, json!({}));
        db.put(
            "sessions",
            "special",
            &json!({"specialist":{"servers":["one"]}}),
        )?;
        assert!(wire(&db, "special", "resume", &mut json!({})).is_err());
        save_binding(
            &db,
            "special",
            &json!({"instructions":"sample","servers":{"one":{}}}),
        )?;
        assert!(!wire(
            &db,
            "special",
            "turn",
            &mut json!({"text":"/skill"})
        )?);
        let mut params = json!({"agentConnections":["other"]});
        wire(&db, "special", "resume", &mut params)?;
        assert!(params.get("agentConfig").is_none());
        Ok(())
    }
}
