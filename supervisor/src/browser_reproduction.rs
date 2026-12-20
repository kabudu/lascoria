//! Confirmed browser checks. A manually supplied server is recorded as an observation;
//! its run result cannot serve as a revision-bound delivery receipt.
use crate::{SharedDb, db::Db};
use anyhow::{Context, Result, ensure};
use lascoria_runtime::browser_recipe::{Recipe, ReplayResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const LIMIT_PER_SESSION: i64 = 24;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Save {
    session_id: String,
    source_turn_id: String,
    replay_id: Uuid,
    url: String,
    recipe: Recipe,
    problem: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Reproduction {
    pub id: Uuid,
    pub session_id: String,
    pub source_turn_id: String,
    pub url: String,
    pub recipe: Recipe,
    pub problem: String,
    pub created_at_millis: u128,
}

fn key(id: Uuid) -> String {
    format!("browser-reproduction:{id}")
}

pub(crate) fn get(db: &Db, id: Uuid) -> Result<Reproduction> {
    let value = db
        .get("presentation", &key(id))?
        .context("Browser check is unavailable")?;
    let stored: Reproduction = serde_json::from_value(value)?;
    stored.recipe.validate()?;
    crate::browser::preview(&stored.url)?;
    ensure!(stored.id == id, "Browser check changed");
    Ok(stored)
}

fn save(db: &Db, params: Value) -> Result<Value> {
    let input: Save = serde_json::from_value(params)?;
    input.recipe.validate()?;
    let target = crate::browser::preview(&input.url)?;
    ensure!(
        !input.problem.trim().is_empty()
            && input.problem.len() <= 3200
            && input.problem.chars().count() <= 800
            && !input.problem.chars().any(|c| c.is_control() && c != '\n'),
        "Describe the issue in up to 800 characters"
    );
    if db.get("presentation", &key(input.replay_id))?.is_some() {
        let prior = get(db, input.replay_id)?;
        ensure!(
            prior.session_id == input.session_id
                && prior.source_turn_id == input.source_turn_id
                && prior.url == target.as_str()
                && prior.recipe == input.recipe
                && prior.problem == input.problem,
            "Browser check already saved with another description"
        );
        return Ok(serde_json::to_value(prior)?);
    }
    let row = db
        .get("sessions", &input.session_id)?
        .context("Session unavailable")?;
    ensure!(
        row["lifecycle"] != "archived"
            && row["state"]["current"] == true
            && row["state"]["activeTurnId"].is_null(),
        "Select an idle session to confirm this check"
    );
    ensure!(
        row["state"]["turns"].as_array().is_some_and(|turns| {
            turns.iter().any(|turn| {
                turn["turnId"] == input.source_turn_id && turn["terminal"] == "completed"
            })
        }),
        "Select a completed task to confirm this check"
    );
    let count: i64 = db.0.query_row(
        "SELECT count(*) FROM presentation WHERE id LIKE 'browser-reproduction:%'
         AND json_extract(value,'$.sessionId')=?1",
        [&input.session_id],
        |row| row.get(0),
    )?;
    ensure!(
        count < LIMIT_PER_SESSION,
        "This session already has 24 saved browser checks"
    );
    let stored = Reproduction {
        id: input.replay_id,
        session_id: input.session_id,
        source_turn_id: input.source_turn_id,
        url: target.to_string(),
        recipe: input.recipe,
        problem: input.problem,
        created_at_millis: crate::db::now_ms(),
    };
    let value = serde_json::to_value(stored)?;
    db.put("presentation", &key(input.replay_id), &value)?;
    Ok(value)
}

fn comparison(db: &Db, params: &Value, write: bool) -> Result<Value> {
    let session_id = params["sessionId"].as_str().context("Session required")?;
    let row = db
        .get("sessions", session_id)?
        .context("Fix session unavailable")?;
    let id: Uuid = serde_json::from_value(row["browserReproductionId"].clone())
        .context("No browser check is linked to this session")?;
    let stored = get(db, id)?;
    let result_key = format!("browser-reproduction-result:{session_id}");
    if write {
        ensure!(
            row["lifecycle"] != "archived"
                && row["state"]["activeTurnId"].is_null()
                && row["workspaceDiscarded"] != true,
            "Wait for the fix session to finish before running its check"
        );
        ensure!(
            params["id"] == json!(id),
            "This fix session's check changed"
        );
        let result: ReplayResult =
            serde_json::from_value(params["result"].clone()).context("Replay result required")?;
        ensure!(
            result.matches(&stored.recipe),
            "Replay result does not match this check"
        );
        let url =
            crate::browser::preview(params["url"].as_str().context("Preview address required")?)?;
        // Persist only the known receipt fields. Preview pages never supply text or files.
        let record = json!({
            "id":id, "sessionId":session_id, "ownerSessionId":stored.session_id,
            "url":url.as_str(), "completedAtMillis":crate::db::now_ms(), "provenance":"manualPreview",
            "result":result,
        });
        db.put("presentation", &result_key, &record)?;
        crate::insights::receipt(
            db,
            session_id,
            None,
            Uuid::new_v4(),
            "Browser check",
            if record["result"]["outcome"] == "passed" {
                "completed"
            } else {
                "failed"
            },
        );
        return Ok(record);
    }
    Ok(json!({
        "check": stored,
        "after": db.get("presentation", &result_key)?,
        "verified": db.get("presentation", &crate::browser_snapshot::receipt_key(session_id))?,
    }))
}

pub(crate) fn handle(db: &SharedDb, operation: &str, params: &Value) -> Result<Value> {
    let db = db
        .lock()
        .map_err(|_| anyhow::anyhow!("Browser check storage unavailable"))?;
    match operation {
        "browser/reproductionSave" => save(&db, params.clone()),
        "browser/reproductionCompare" => comparison(&db, params, false),
        "browser/reproductionResult" => comparison(&db, params, true),
        "browser/reproductionList" => {
            let session = params["sessionId"].as_str().context("Session required")?;
            let source = params["sourceTurnId"].as_str().context("Task required")?;
            let mut query = db.0.prepare(
                "SELECT value FROM presentation WHERE id LIKE 'browser-reproduction:%'
                 AND json_extract(value,'$.sessionId')=?1 AND json_extract(value,'$.sourceTurnId')=?2
                 ORDER BY json_extract(value,'$.createdAtMillis') DESC LIMIT ?3",
            )?;
            let records = query
                .query_map(
                    rusqlite::params![session, source, LIMIT_PER_SESSION],
                    |row| row.get::<_, String>(0),
                )?
                .map(|row| Ok(serde_json::from_str::<Reproduction>(&row?)?))
                .collect::<Result<Vec<_>>>()?;
            Ok(json!({ "checks": records }))
        }
        _ => anyhow::bail!("Unsupported browser check operation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_is_idempotent_but_cannot_rewrite_a_check_or_cross_the_task() -> Result<()> {
        let db = Db::open(std::path::Path::new(":memory:"))?;
        db.put(
            "sessions",
            "fixture",
            &json!({"state":{"current":true,"turns":[{"terminal":"completed","turnId":"checkout"}]}}),
        )?;
        let id = Uuid::new_v4();
        let mut input = json!({
            "sessionId":"fixture", "sourceTurnId":"checkout", "replayId":id,
            "url":"http://localhost:3000", "problem":"Saving fails",
            "recipe":{"steps":["Save"], "expected":"Saved"}
        });
        let first = save(&db, input.clone())?;
        let stamp = db.version();
        assert_eq!(first, save(&db, input.clone())?);
        assert_eq!(stamp, db.version());
        input["recipe"]["expected"] = json!("Cancelled");
        assert!(save(&db, input.clone()).is_err());
        input["replayId"] = json!(Uuid::new_v4());
        input["sourceTurnId"] = json!("unrelated");
        assert!(save(&db, input).is_err());
        Ok(())
    }
}
