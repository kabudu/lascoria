//! One bounded notebook per authorised source. Only current, unambiguous entries reach recall.
use super::{memory_key, scope, valid};
use crate::db::{Db, now_ms};
use anyhow::{Context, Result, bail, ensure};
use mnemara_core::{
    EngineConfig, MemoryQualityState, MemoryRecord, MemoryRecordKind, MemoryScope,
    MemoryTrustLevel, RecallPlanner, RecallQuery,
};
use serde_json::{Value, json};

fn text(p: &Value, field: &str, max: usize) -> Result<Option<String>> {
    crate::projects::note_text(p.get(field), max, field)
}

pub(super) fn rank(key: &str, entries: &[Value], query: String) -> Result<Vec<Value>> {
    ranked(key, entries, query, 8)
}
pub(super) fn ranked(
    key: &str,
    entries: &[Value],
    query: String,
    limit: usize,
) -> Result<Vec<Value>> {
    let scope = MemoryScope {
        tenant_id: "local".into(),
        namespace: key.into(),
        actor_id: "developer".into(),
        conversation_id: None,
        session_id: None,
        source: "manual".into(),
        labels: vec![],
        trust_level: MemoryTrustLevel::Observed,
    };
    let mut records = Vec::new();
    for e in entries.iter().filter(|e| e["eligible"] == true) {
        let pinned = e["pinned"] == true;
        let stamp = e["updated"].as_u64().context("Missing timestamp")?;
        let record = MemoryRecord {
            id: e["id"].as_str().context("Missing ID")?.into(),
            scope: MemoryScope {
                trust_level: if pinned {
                    MemoryTrustLevel::Pinned
                } else {
                    MemoryTrustLevel::Observed
                },
                ..scope.clone()
            },
            kind: if e["kind"] == "Preference" {
                MemoryRecordKind::Preference
            } else {
                MemoryRecordKind::Fact
            },
            content: ["topic", "note", "why", "rejected", "path"]
                .into_iter()
                .filter_map(|field| e[field].as_str())
                .collect::<Vec<_>>()
                .join(" "),
            quality_state: MemoryQualityState::Active,
            created_at_unix_ms: stamp,
            updated_at_unix_ms: stamp,
            expires_at_unix_ms: e["expires"].as_u64(),
            importance_score: if pinned {
                1.0
            } else if e["transient"] == true {
                0.25
            } else {
                0.5
            },
            summary: None,
            source_id: None,
            metadata: Default::default(),
            artifact: None,
            episode: None,
            historical_state: Default::default(),
            lineage: vec![],
            conflict: None,
        };
        records.push(record);
    }
    let planner = RecallPlanner::from_engine_config(&EngineConfig::default());
    let mut hits = planner.plan(
        &records,
        &RecallQuery {
            scope,
            query_text: query,
            max_items: records.len().max(1),
            token_budget: None,
            filters: Default::default(),
            include_explanation: true,
        },
    );
    hits.sort_by(|a, b| b.hit.breakdown.total.total_cmp(&a.hit.breakdown.total));
    Ok(hits
        .into_iter()
        .filter(|h| !h.matched_terms.is_empty())
        .take(limit)
        .map(|h| json!({"id":h.hit.record.id,"matches":h.matched_terms}))
        .collect())
}

struct Notebook {
    row: Value,
    settings: String,
    policy: Value,
    peer: Value,
    key: String,
    book: Value,
}

fn disabled(policy: &Value, key: &str) -> bool {
    policy["disabled"]
        .as_array()
        .is_some_and(|flags| flags.iter().any(|item| item == key))
}

// Called both before a visit scan and when committing it. Never hold the
// database lock during Git or filesystem reads.
fn load(db: &Db, p: &Value) -> Result<Notebook> {
    let row = scope(db, p)?;
    let local = memory_key(&row, p)?;
    let policy_key = row["projectContext"]["id"].as_str().map_or_else(
        || format!("intelligence:{local}"),
        |id| format!("intelligence:project:{id}"),
    );
    let global = p["global"] == true;
    let settings = if global {
        "intelligence:global"
    } else {
        &policy_key
    };
    let policy = db
        .get("presentation", settings)?
        .unwrap_or_else(|| json!({"revision":0,"disabled":[]}));
    let peer = db
        .get(
            "presentation",
            if global {
                &policy_key
            } else {
                "intelligence:global"
            },
        )?
        .unwrap_or_default();
    let key = if global {
        "knowledge:preferences".to_string()
    } else {
        format!("knowledge:{local}")
    };
    let book = db
        .get("presentation", &key)?
        .unwrap_or_else(|| json!({"revision":0,"entries":[],"disabled":[]}));
    if p["action"] == "visit" {
        ensure!(
            !global && !disabled(&policy, "activity") && !disabled(&peer, "activity"),
            "Activity is off"
        );
        ensure!(
            p["activityRevision"] == book["activityRevision"].as_u64().unwrap_or_default(),
            "Memory changed. Refresh before editing."
        );
    }
    Ok(Notebook {
        row,
        settings: settings.into(),
        policy,
        peer,
        key,
        book,
    })
}

pub(super) fn check_visit(db: &Db, p: &Value) -> Result<()> {
    ensure!(p["action"] == "visit", "Expected a visit");
    load(db, p).map(drop)
}

pub(crate) fn knowledge(db: &Db, p: &Value) -> Result<Value> {
    let Notebook {
        row,
        settings,
        mut policy,
        peer,
        key,
        mut book,
    } = load(db, p)?;
    let global = p["global"] == true;
    let version = book["revision"].as_u64().context("Invalid notebook")?;
    let action = p["action"].as_str().context("Choose an action")?;
    let activity_version = book["activityRevision"].as_u64().unwrap_or_default();
    let marker = matches!(action, "visit" | "clearActivity");
    let now = u64::try_from(now_ms())?;
    let revision = &row["projectContext"]["revision"];
    let mut entries = book["entries"]
        .take()
        .as_array()
        .context("Invalid entries")?
        .clone();
    if action != "read" {
        ensure!(
            match action {
                "settings" | "visit" => true, // Independent settings and visit revisions.
                "clearActivity" => p["activityRevision"] == activity_version,
                _ => p["revision"] == version,
            },
            "Memory changed. Refresh before editing."
        );
        let index = entries.iter().position(|e| e["id"] == p["id"]);
        match action {
            "save" => {
                let kind = p["kind"].as_str().context("Choose a category")?;
                ensure!(
                    matches!(
                        kind,
                        "Convention" | "Constraint" | "Implementation" | "Preference" | "Decision"
                    ),
                    "Unknown category"
                );
                ensure!(
                    !global || (kind == "Preference" && p["confirmGlobal"] == true),
                    "Confirm use in all projects"
                );
                let topic = text(p, "topic", 80)?.context("Name the topic")?;
                let note = text(p, "note", 800)?.context("Enter a note")?;
                let mut entry = json!({"kind":kind,"topic":topic,"note":note,"updated":now,"session":row["id"],"projectRevision":revision,"pinned":p["pinned"]==true});
                if global {
                    entry["session"] = Value::Null;
                    entry["projectRevision"] = Value::Null;
                } else {
                    entry["why"] = json!(text(p, "why", 400)?);
                    if kind == "Decision" {
                        entry["rejected"] = json!(text(p, "rejected", 400)?);
                    }
                    if let Some(path) = text(p, "path", 240)? {
                        let digest = p["digest"].as_str().context("Choose a scanned file")?;
                        ensure!(
                            valid(&path)
                                && digest.len() == 43
                                && digest
                                    .bytes()
                                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
                            "Invalid file reference"
                        );
                        entry["path"] = json!(path);
                        entry["digest"] = json!(digest);
                        if !p["imports"].is_null() {
                            let paths = p["imports"]
                                .as_array()
                                .context("Invalid reviewed imports")?;
                            ensure!(
                                paths.len() <= 16
                                    && paths.iter().all(|v| v
                                        .as_str()
                                        .is_some_and(|s| s.len() <= 240 && valid(s))),
                                "Invalid reviewed imports"
                            );
                            entry["imports"] = json!(paths);
                        }
                    }
                }
                if !p["expires"].is_null() {
                    entry["expires"] = json!(
                        p["expires"]
                            .as_u64()
                            .filter(|t| *t <= 253402300799999)
                            .context("Choose an expiry")?
                    );
                }
                if p["id"].is_null() {
                    ensure!(entries.len() < 64, "Forget an entry first");
                    entry["id"] = json!(uuid::Uuid::new_v4());
                    entries.push(entry);
                } else {
                    let i = index.context("Entry removed")?;
                    let mut old = entries.remove(i);
                    entry["id"] = old["id"].clone();
                    let mut history = old["history"]
                        .take()
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
                    history.push(old);
                    entry["history"] =
                        json!(history.into_iter().rev().take(4).rev().collect::<Vec<_>>());
                    entries.push(entry);
                }
            }
            "forget" => {
                entries.remove(index.context("Entry removed")?);
            }
            "visit" => {
                let files = p["files"].as_object().context("Missing file digests")?;
                ensure!(
                    files.len() <= 512
                        && files.iter().all(|(path, v)| valid(path)
                            && v.as_str().is_some_and(|v| v.len() == 43
                                && v.bytes().all(
                                    |b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')
                                ))),
                    "Invalid file digests"
                );
                book["visit"] = json!({"at":now,"files":files,"partial":p["partial"]==true});
            }
            "clearActivity" => {
                ensure!(!global, "Choose a local session first");
                book.as_object_mut()
                    .context("Invalid notebook")?
                    .remove("visit");
            }
            "dismiss" => {
                let key = p["fingerprint"].as_str().context("Missing suggestion")?;
                ensure!(
                    !global && key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
                    "Invalid suggestion"
                );
                let mut dismissed = book["dismissed"]
                    .take()
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                dismissed.retain(|item| item != key);
                dismissed.push(json!(key));
                book["dismissed"] = json!(
                    dismissed
                        .into_iter()
                        .rev()
                        .take(64)
                        .rev()
                        .collect::<Vec<_>>()
                );
            }
            "settings" => {
                let items = p["disabled"].as_array().context("Choose settings")?;
                ensure!(
                    items.len() <= 4
                        && items.iter().all(|s| matches!(
                            s.as_str(),
                            Some("recall" | "suggestions" | "drift" | "activity")
                        )),
                    "Invalid setting"
                );
                let mut items = items.clone();
                items.sort_unstable_by(|a, b| a.as_str().cmp(&b.as_str()));
                items.dedup();
                let prior = policy["revision"].as_u64().context("Invalid settings")?;
                ensure!(
                    p["settingsRevision"] == prior,
                    "Settings changed. Refresh first."
                );
                policy = json!({"revision":prior.checked_add(1).context("Revision exhausted")?,"disabled":items});
            }
            _ => bail!("Unknown memory action"),
        }
        if marker {
            book["activityRevision"] = json!(
                activity_version
                    .checked_add(1)
                    .context("Revision exhausted")?
            );
        } else if action != "settings" {
            book["revision"] = json!(version.checked_add(1).context("Revision exhausted")?);
        }
    }
    book["entries"] = json!(entries);
    let activity_bytes = if book["visit"].is_null() {
        0
    } else {
        serde_json::to_vec(&book["visit"])?.len()
    };
    // File count, path length and digest format independently bound the marker.
    let bytes = serde_json::to_vec(&book)?
        .len()
        .saturating_sub(activity_bytes);
    ensure!(
        marker || matches!(action, "read" | "forget" | "settings") || bytes <= 256 * 1024,
        "Memory is full. Shorten or forget a note."
    );
    let query = text(p, "query", 256)?;
    let allow = !disabled(&policy, "recall") && !disabled(&peer, "recall");
    for e in &mut entries {
        e["expired"] = json!(e["expires"].as_u64().is_some_and(|t| t <= now));
        e["stale"] = json!(!global && e["projectRevision"] != *revision);
    }
    let mut topics = std::collections::BTreeMap::new();
    for e in &entries {
        if e["expired"] == false && e["stale"] == false {
            let topic = e["topic"].as_str().context("Missing topic")?.to_lowercase();
            let note = e["note"].as_str().context("Missing note")?;
            let group = topics
                .entry(topic)
                .or_insert_with(|| (note.to_owned(), false));
            group.1 |= group.0 != note;
        }
    }
    for e in &mut entries {
        let current = e["expired"] == false && e["stale"] == false;
        let conflict = current
            && topics
                .get(&e["topic"].as_str().context("Missing topic")?.to_lowercase())
                .is_some_and(|(_, conflict)| *conflict);
        e["conflict"] = json!(conflict);
        e["eligible"] = json!(current && !conflict);
    }
    let hits = if let Some(query) = query.filter(|_| allow) {
        rank(&key, &entries, query)?
    } else {
        vec![]
    };
    if action == "settings" {
        db.put("presentation", &settings, &policy)?;
    } else if action != "read" {
        db.put("presentation", &key, &book)?;
    }
    book["compareImports"] = json!(!disabled(&policy, "drift") && !disabled(&peer, "drift"));
    book["disabled"] = policy["disabled"].clone();
    book["settingsRevision"] = policy["revision"].clone();
    book["otherSettingsRevision"] = peer["revision"].clone();
    book["activityBytes"] = json!(activity_bytes);
    if !marker {
        book["activityRevision"] = json!(activity_version);
    }
    if disabled(&peer, "activity") || disabled(&policy, "activity") {
        book.as_object_mut()
            .context("Invalid notebook")?
            .remove("visit");
    }
    book["hits"] = json!(hits);
    book["bytes"] = json!(bytes);
    book["entries"] = json!(entries);
    Ok(book)
}

pub(super) fn recall_scope(db: &Db, p: &Value) -> Result<Value> {
    let row = exploration_scope(db, p)?;
    ensure!(
        row["allowNotes"] == true && row["allowExamples"] == true,
        "Recall or suggestions are off in Settings"
    );
    Ok(row)
}

pub(super) fn exploration_scope(db: &Db, p: &Value) -> Result<Value> {
    let notebook = load(db, p)?;
    let allowed = |key| !disabled(&notebook.policy, key) && !disabled(&notebook.peer, key);
    let mut row = notebook.row;
    row["allowNotes"] = json!(allowed("recall"));
    row["allowExamples"] = json!(allowed("suggestions"));
    row["recallVersion"] = json!([
        notebook.book["revision"],
        notebook.policy["revision"],
        notebook.peer["revision"]
    ]);
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    fn state() -> Result<Db> {
        let db = Db::open(Path::new(":memory:"))?;
        for (id, project, path) in [
            ("a", "app", "one"),
            ("b", "app", "one"),
            ("c", "other", "one"),
            ("d", "app", "two"),
        ] {
            if id != "d" {
                db.put(
                    "presentation",
                    &format!("project:{project}"),
                    &json!({"id":project,"revision":1,"folders":[{"id":"root","path":path}]}),
                )?;
            }
            db.put("sessions",id,&json!({"lifecycle":"connected","projectContext":{"id":project,"revision":1,"folders":[{"id":"root","path":path}]}}))?;
        }
        Ok(db)
    }
    fn params() -> Value {
        json!({"sessionId":"a","folderId":"root","projectRevision":1,"action":"save","revision":0,"kind":"Decision","topic":"Checkout retry","note":"Preserve basket","why":"Avoid loss","rejected":"Reset order","query":"basket"})
    }
    #[test]
    fn large_marker_does_not_consume_note_storage() -> Result<()> {
        let db = state()?;
        let mut p = params();
        p["query"] = json!("loss");
        let first = knowledge(&db, &p)?;
        assert_eq!(first["hits"][0]["id"], first["entries"][0]["id"]);
        let mut marker = p.clone();
        marker["action"] = json!("visit");
        marker["activityRevision"] = json!(0);
        marker["partial"] = json!(true);
        marker["files"] = json!(
            (0..512)
                .map(|i| (format!("{i}/{}.ts", "a".repeat(230)), "d".repeat(43)))
                .collect::<std::collections::BTreeMap<_, _>>()
        );
        let marked = knowledge(&db, &marker)?;
        assert!(marked["activityBytes"].as_u64().unwrap() > 65536);
        assert!(marked["bytes"].as_u64().unwrap() < 1024);
        assert_eq!(marked["visit"]["partial"], true);
        p["revision"] = first["revision"].clone();
        p["id"] = first["entries"][0]["id"].clone();
        assert_eq!(knowledge(&db, &p)?["revision"], 2);
        Ok(())
    }

    #[test]
    fn notebook_normalizes_duplicate_controls_and_category_fields() -> Result<()> {
        let db = state()?;
        let mut p = params();
        p["kind"] = json!("Constraint");
        assert!(knowledge(&db, &p)?["entries"][0]["rejected"].is_null());
        p["action"] = json!("dismiss");
        p["fingerprint"] = json!("a".repeat(64));
        for rev in 1..=2 {
            p["revision"] = json!(rev);
            assert_eq!(knowledge(&db, &p)?["dismissed"], json!(["a".repeat(64)]));
        }
        p["action"] = json!("settings");
        p["settingsRevision"] = json!(0);
        p["disabled"] = json!(["recall", "activity", "recall"]);
        assert_eq!(
            knowledge(&db, &p)?["disabled"],
            json!(["activity", "recall"])
        );
        Ok(())
    }
    #[test]
    fn disposable_visit_and_policy_cas() -> Result<()> {
        let db = state()?;
        let mut p = params();
        knowledge(&db, &p)?;
        p["revision"] = json!(1);
        p["action"] = json!("visit");
        p["activityRevision"] = json!(0);
        p["files"] = json!({"../outside":"a".repeat(43)});
        assert!(knowledge(&db, &p).is_err());
        p["files"] = json!({"app.ts":"a".repeat(43)});
        let saved = knowledge(&db, &p)?;
        assert!(saved["activityBytes"].as_u64().unwrap() > 0);
        p["action"] = json!("settings");
        assert_eq!(saved["revision"], 1);
        assert_eq!(saved["activityRevision"], 1);
        p["settingsRevision"] = json!(0);
        p["revision"] = json!(0); // Stale note revision must not prevent changing settings.
        p["disabled"] = json!(["activity"]);
        assert!(knowledge(&db, &p)?["visit"].is_null());
        assert!(knowledge(&db, &p).is_err());
        p["action"] = json!("visit");
        assert!(knowledge(&db, &p).is_err());
        p["activityRevision"] = json!(1);
        assert!(check_visit(&db, &p).is_err());
        p["action"] = json!("settings");
        p["settingsRevision"] = json!(1);
        p["disabled"] = json!([]);
        assert_eq!(knowledge(&db, &p)?["visit"], saved["visit"]);
        p["action"] = json!("visit");
        check_visit(&db, &p)?;
        p["activityRevision"] = json!(0);
        assert!(check_visit(&db, &p).is_err());
        p["action"] = json!("clearActivity");
        assert!(knowledge(&db, &p).is_err());
        p["activityRevision"] = json!(1);
        let cleaned = knowledge(&db, &p)?;
        assert_eq!(cleaned["activityBytes"], 0);
        assert_eq!(cleaned["entries"], saved["entries"]);
        Ok(())
    }
    #[test]
    fn scope_and_history() -> Result<()> {
        let db = state()?;
        let mut p = params();
        let saved = knowledge(&db, &p)?;
        assert_eq!(saved["hits"][0]["id"], saved["entries"][0]["id"]);
        p["sessionId"] = json!("b");
        assert!(knowledge(&db, &p).is_err());
        p["action"] = json!("read");
        assert_eq!(knowledge(&db, &p)?, saved);
        p["sessionId"] = json!("d");
        assert!(knowledge(&db, &p).is_err());
        {
            p["sessionId"] = json!("c");
            assert_eq!(knowledge(&db, &p)?["entries"], json!([]));
        }
        let mut p = params();
        p["id"] = saved["entries"][0]["id"].clone();
        p["revision"] = json!(1);
        p["note"] = json!("Keep cart");
        let edited = knowledge(&db, &p)?;
        assert_eq!(edited["entries"][0]["history"][0]["why"], "Avoid loss");
        assert_eq!(edited["hits"], json!([]));
        p["action"] = json!("forget");
        p["revision"] = json!(2);
        assert_eq!(knowledge(&db, &p)?["entries"], json!([]));
        let mut row = db.get("sessions", "a")?.unwrap();
        row["projectContext"]["revision"] = json!(2);
        db.put("sessions", "a", &row)?;
        p["action"] = json!("read");
        assert!(knowledge(&db, &p).is_err());
        Ok(())
    }
    #[test]
    fn revoked_folder_blocks_even_applied_session() -> Result<()> {
        let db = state()?;
        let mut p = params();
        knowledge(&db, &p)?;
        db.put(
            "presentation",
            "project:app",
            &json!({"id":"app","revision":2,"folders":[]}),
        )?;
        p["action"] = json!("read");
        assert!(knowledge(&db, &p).is_err());
        Ok(())
    }
    #[test]
    fn earlier_revision_cannot_suppress_current_guidance() -> Result<()> {
        let db = state()?;
        let mut p = params();
        knowledge(&db, &p)?;
        let mut row = db.get("sessions", "a")?.unwrap();
        row["projectContext"]["revision"] = json!(2);
        db.put("sessions", "a", &row)?;
        db.put("presentation", "project:app", &row["projectContext"])?;
        p["projectRevision"] = json!(2);
        p["revision"] = json!(1);
        p["note"] = json!("Keep the basket");
        let book = knowledge(&db, &p)?;
        assert_eq!(book["entries"][0]["stale"], true);
        assert_eq!(book["entries"][0]["conflict"], false);
        assert_eq!(book["hits"][0]["id"], book["entries"][1]["id"]);
        Ok(())
    }
    #[test]
    fn conflict_and_expiry() -> Result<()> {
        let db = state()?;
        let mut p = params();
        knowledge(&db, &p)?;
        p["revision"] = json!(1);
        p["note"] = json!("Empty basket");
        let both = knowledge(&db, &p)?;
        assert_eq!(both["hits"], json!([]));
        assert_eq!(both["entries"][0]["conflict"], true);
        p["id"] = both["entries"][1]["id"].clone();
        p["revision"] = json!(2);
        p["expires"] = json!(1);
        assert_eq!(
            knowledge(&db, &p)?["hits"][0]["id"],
            both["entries"][0]["id"]
        );
        Ok(())
    }
    #[test]
    fn only_explicit_preferences_cross_projects() -> Result<()> {
        let db = state()?;
        let mut p = params();
        p["global"] = json!(true);
        assert!(knowledge(&db, &p).is_err());
        p["kind"] = json!("Preference");
        assert!(knowledge(&db, &p).is_err());
        p["confirmGlobal"] = json!(true);
        knowledge(&db, &p)?;
        p["sessionId"] = json!("c");
        p["action"] = json!("read");
        let result = knowledge(&db, &p)?;
        assert_eq!(result["entries"][0]["session"], Value::Null);
        assert!(!result.to_string().contains("Avoid loss"));
        assert_eq!(result["hits"].as_array().unwrap().len(), 1);
        let mut settings = params();
        settings["sessionId"] = json!("c");
        settings["action"] = json!("settings");
        settings["settingsRevision"] = json!(0);
        settings["disabled"] = json!(["recall"]);
        knowledge(&db, &settings)?;
        assert_eq!(knowledge(&db, &p)?["hits"], json!([]));
        Ok(())
    }
}
