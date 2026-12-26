//! Ephemeral local recall. Only notebook entries live in memory storage. The
//! ranked source and transcript candidates exist for the duration of this read.
use super::{knowledge, source, workspace};
use crate::{studio::files, worker::SharedDb};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};

fn terms(query: &str) -> Vec<String> {
    query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.chars().nth(1).is_some())
        .take(8)
        .map(str::to_lowercase)
        .collect()
}
fn relevant(text: &str, words: &[String]) -> bool {
    let text = text.to_lowercase();
    words.iter().any(|s| text.contains(s))
}
#[derive(Default)]
struct Scan {
    candidates: Vec<Value>,
    impact: Vec<Value>,
    partial: bool,
}
fn references(root: &Path, map: &Value, query: &str, focus: &str) -> Result<Scan> {
    let words = terms(query);
    if words.is_empty() {
        return Ok(Scan::default());
    }
    let mut partial = map["partial"] == true;
    let mut candidates = Vec::new();
    let mut impact = Vec::new();
    let nodes = map["nodes"]
        .as_array()
        .context("Source inventory unavailable")?;
    let mut budget: usize = 2 * 1024 * 1024;
    let mut inspected = 0;
    for node in nodes {
        let Some(path) = node["path"].as_str().filter(|s| files::validate(s).is_ok()) else {
            continue;
        };
        if !focus.is_empty()
            && node["links"]
                .as_array()
                .is_some_and(|ls| ls.iter().any(|l| l["path"] == focus))
        {
            if impact.len() < 20 {
                let test = path.split(['/', '.', '_', '-']).any(|s| {
                    matches!(
                        s.to_ascii_lowercase().as_str(),
                        "test" | "tests" | "spec" | "specs"
                    )
                });
                impact.push(json!({"path":path,"test":test}));
            } else {
                partial = true;
            }
        }
        if candidates.len() >= 120 || !node["digest"].is_string() {
            partial = true;
            continue;
        }
        if inspected >= 128 || budget == 0 {
            partial = true;
            continue;
        }
        inspected += 1;
        let Ok(file) = files::read_bounded(root, path, budget) else {
            partial = true;
            continue;
        };
        budget = budget.saturating_sub(file.text.len());
        if node["digest"] != source::fingerprint(file.text.as_bytes()) {
            partial = true;
            continue;
        }
        let title = path.replace(['/', '.', '-', '_'], " ");
        let matched = relevant(&title, &words);
        if matched {
            candidates.push(json!({"kind":"File","path":path,"topic":title,"line":1,"note":path}));
        }
        for (n, line) in file
            .text
            .lines()
            .enumerate()
            .filter(|(_, l)| l.len() <= 300 && relevant(l, &words))
            .take(2)
        {
            let symbol = line.split_whitespace().take(5).any(|s| {
                matches!(
                    s,
                    "class"
                        | "function"
                        | "enum"
                        | "interface"
                        | "type"
                        | "struct"
                        | "fn"
                        | "def"
                        | "const"
                        | "func"
                )
            });
            candidates.push(json!({"kind":if symbol{"Symbol"}else{"Reference"},"path":path,"topic":title,"line":n+1,"note":line.trim()}));
        }
    }
    Ok(Scan {
        candidates,
        impact,
        partial,
    })
}

pub(super) fn check_scope(db: &crate::db::Db, input: &Value) -> Result<Value> {
    check_generation(db, input)?;
    knowledge::recall_scope(db, input)
}
pub(super) fn check_generation(db: &crate::db::Db, input: &Value) -> Result<()> {
    let generation = input["generation"]
        .as_i64()
        .context("Refresh the session")?;
    let current:bool=db.0.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND json_extract(value,'$.generation')=?2)", rusqlite::params![input["sessionId"].as_str(),generation],|r|r.get(0)).context("Cannot check this session")?;
    ensure!(current, "Refresh the session");
    Ok(())
}

fn message_for(item: &Value, id: &str) -> bool {
    matches!(item["kind"].as_str(), Some("userMessage" | "agentMessage"))
        && (item["sourceSessionId"].is_null() || item["sourceSessionId"] == id)
}

pub async fn recall(db: &SharedDb, p: &Value) -> Result<Value> {
    let query =
        crate::projects::note_text(p.get("query"), 160, "Search")?.context("Enter a search")?;
    let session = p["sessionId"]
        .as_str()
        .context("Select a session")?
        .to_owned();
    ensure!(
        !terms(&query).is_empty(),
        "Enter at least two letters or numbers"
    );
    let input = json!({"generation":p["generation"],"action":"read","sessionId":p["sessionId"],"folderId":p["folderId"],"projectRevision":p["projectRevision"]});
    let row = {
        let guard = db
            .lock()
            .map_err(|_| anyhow::anyhow!("Session unavailable"))?;
        check_scope(&guard, &input)?
    };
    let scoped = workspace::scoped(&row, input["folderId"].as_str())?;
    let root = std::path::PathBuf::from(scoped["workspace"].as_str().context("Select a folder")?);
    let map = super::read(db, &input).await?;
    let focus = p["focus"].as_str().unwrap_or("").to_owned();
    let q = query.clone();
    let (map, scan) = tokio::task::spawn_blocking(move || {
        let scan = references(&root, &map, &q, &focus)?;
        Ok::<_, anyhow::Error>((map, scan))
    })
    .await??;
    let (book, history, local, key) = {
        let guard = db
            .lock()
            .map_err(|_| anyhow::anyhow!("Session unavailable"))?;
        ensure!(check_scope(&guard, &input)? == row, "Project changed");
        let book = knowledge(&guard, &input)?;
        let local = super::memory(&guard, &input, false)?;
        // Return only message fields from the most recent projection window.
        // In particular, do not materialise tool arguments, attachments or outputs.
        let history: String = guard
            .0
            .query_row(
                "WITH projection AS MATERIALIZED (
             SELECT value, json_array_length(value,'$.state.items') AS total FROM sessions
             WHERE id=?1 AND json_extract(value,'$.generation')=?2
           ), recent AS MATERIALIZED (
              SELECT i.value AS item
              FROM projection s, json_each(s.value,'$.state.items') i
              WHERE i.key>=s.total-151
              ORDER BY i.key
           )
           SELECT json_group_array(json_object(
             'kind',json_extract(item,'$.kind'),
             'sourceSessionId',json_extract(item,'$.sourceSessionId'),
             'turnId',json_extract(item,'$.turnId'),
             'text',CASE WHEN json_extract(item,'$.kind') IN ('userMessage','agentMessage')
                AND coalesce(json_extract(item,'$.sourceSessionId'),?1)=?1
                THEN substr(coalesce(json_extract(item,'$.text'),json_extract(item,'$.displayText')),1,4096) END
           )) FROM recent",
                rusqlite::params![session, p["generation"].as_i64()],
                |r| r.get(0),
            )
            .context("Session history unavailable")?;
        (book, history, local, super::memory_key(&row, &input)?)
    };
    let revision = local["revision"].clone();
    let (book, result) = tokio::task::spawn_blocking(move || {
        let Scan {
            mut candidates,
            impact,
            mut partial,
        } = scan;
        let words = terms(&query);
        let items: Vec<Value> = serde_json::from_str(&history)?;
        partial |= items.len() > 150;
        let mut seen = HashSet::new();
        for item in items
            .iter()
            .rev()
            .take(150)
            .filter(|i| message_for(i, &session))
        {
            let Some(text) = item["text"].as_str() else {
                continue;
            };
            let snippet = text
                .lines()
                .take(80)
                .map(|l| l.chars().take(320).collect::<String>())
                .find(|l| relevant(l, &words));
            if let Some(note) = snippet
                && seen.insert(note.clone())
            {
                let kind = if item["kind"] == "userMessage" {
                    "Task"
                } else {
                    "Transcript"
                };
                candidates
                    .push(json!({"kind":kind,"topic":"Session","note":note,"turn":item["turnId"]}));
            }
            if seen.len() >= 32 {
                partial = true;
                break;
            }
        }
        let current = |e: &Value| {
            map["nodes"].as_array().is_some_and(|nodes| {
                nodes.iter().any(|n| {
                    n["path"] == e["path"]
                        && n["digest"].is_string()
                        && (e["digest"].is_null() || n["digest"] == e["digest"])
                })
            })
        };
        for e in local["decisions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|e| current(e))
        {
            candidates.push(
                json!({"kind":"Decision","path":e["path"],"topic":e["path"],"note":e["note"]}),
            );
        }
        let mut entries: Vec<Value> = book["entries"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|e| e["eligible"] == true && (e["path"].is_null() || current(e)))
            .cloned()
            .collect();
        for (n, mut candidate) in candidates.into_iter().enumerate() {
            candidate["id"] = json!(format!("studio-{n}"));
            candidate["eligible"] = json!(true);
            candidate["transient"] = json!(true);
            // Avoid manufacturing a recency advantage over curated notebook entries.
            candidate["updated"] = json!(0);
            entries.push(candidate);
        }
        let hits = knowledge::rank(&key, &entries, query)?;
        let mut results = vec![];
        for hit in hits {
            if let Some(e) = entries.iter().find(|e| e["id"] == hit["id"]) {
                results.push(
                    json!({"kind":e["kind"],"path":e["path"],"topic":e["topic"],"note":e["note"],
                    "line":e["line"],"turn":e["turn"],"matches":hit["matches"]}),
                );
            }
        }
        Ok::<_, anyhow::Error>((
            book,
            json!({"results":results,"impact":impact,"partial":partial}),
        ))
    })
    .await??;
    let guard = db
        .lock()
        .map_err(|_| anyhow::anyhow!("Session unavailable"))?;
    ensure!(
        check_scope(&guard, &input)? == row
            && super::memory(&guard, &input, false)?["revision"] == revision,
        "Project changed"
    );
    // Re-evaluate expiry and conflicts as well as explicit edits made during ranking.
    let latest = knowledge(&guard, &input)?;
    ensure!(
        [
            "revision",
            "entries",
            "settingsRevision",
            "otherSettingsRevision"
        ]
        .iter()
        .all(|field| latest[*field] == book[*field]),
        "Project memory changed. Search again."
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unverified_paths_do_not_become_search_results() -> Result<()> {
        let map = json!({"nodes":[{"path":"missing-harbour.ts","digest":"stale"}]});
        let scan = references(&std::env::temp_dir(), &map, "harbour", "")?;
        assert!(scan.partial && scan.candidates.is_empty());
        Ok(())
    }
    #[test]
    fn excludes_other_sessions_and_tools() {
        for (kind, source, allow) in [
            ("agentMessage", Some("child"), false),
            ("agentMessage", Some("root"), true),
            ("userMessage", None, true),
            ("toolCall", None, false),
        ] {
            assert_eq!(
                message_for(&json!({"sourceSessionId":source,"kind":kind}), "root"),
                allow
            );
        }
    }
}
