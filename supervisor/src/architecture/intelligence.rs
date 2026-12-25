//! An explicit, ephemeral comparison. Each folder keeps its own notebook and trust boundary.
use super::{knowledge, source, studio_recall, workspace};
use crate::{db::Db, mission::outcome, studio::files, worker::SharedDb};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{collections::BTreeSet, path::Path};

const CONCEPTS: &[&[&str]] = &[
    &[
        "authentication",
        "authenticate",
        "auth",
        "login",
        "signin",
        "oauth",
        "oidc",
        "identity",
        "sso",
    ],
    &[
        "authorization",
        "permissions",
        "permission",
        "access",
        "roles",
        "rbac",
    ],
    &[
        "payment", "payments", "billing", "checkout", "charge", "invoice",
    ],
    &["storage", "database", "sqlite", "persistence", "repository"],
    &["notifications", "alerts", "notification", "notify"],
    &["latency", "performance", "slow", "timing"],
    &["cache", "caching", "memoize", "memoization"],
    &["retry", "retries", "backoff"],
    &["logging", "logger", "logs", "telemetry", "tracing"],
];
fn concepts(query: &str) -> Vec<String> {
    let query = query
        .to_lowercase()
        .replace("sign in", "signin")
        .replace("log in", "login");
    let mut words = Vec::new();
    for word in query
        .split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|s| {
            s.len() > 1
                && !matches!(
                    s.as_str(),
                    "the"
                        | "what"
                        | "if"
                        | "to"
                        | "would"
                        | "our"
                        | "we"
                        | "change"
                        | "replace"
                        | "replacing"
                        | "affect"
                        | "which"
                        | "and"
                        | "is"
                        | "of"
                        | "in"
                        | "are"
                        | "how"
                        | "do"
                        | "does"
                        | "an"
                        | "this"
                )
        })
        .take(10)
    {
        if !words.contains(&word) {
            words.push(word);
        }
    }
    let mut expanded = words.clone();
    for group in CONCEPTS {
        if words.iter().any(|w| group.contains(&w.as_str())) {
            for term in *group {
                if !words.iter().any(|w| w == term) {
                    expanded.push((*term).into())
                }
            }
        }
    }
    expanded
}

fn authorise(db: &Db, inputs: &[Value], revision: &Value) -> Result<Vec<Value>> {
    let rows = inputs
        .iter()
        .map(|p| studio_recall::check_scope(db, p))
        .collect::<Result<Vec<_>>>()?;
    let first = &rows[0];
    let cross = rows
        .iter()
        .any(|r| r["projectContext"]["id"] != first["projectContext"]["id"]);
    let mut keys = BTreeSet::new();
    for (row, input) in rows.iter().zip(inputs) {
        ensure!(
            keys.insert(super::memory_key(row, input)?),
            "Select each folder once"
        );
        if cross {
            outcome::check_link(db, revision, &row["projectContext"])?;
        } else {
            ensure!(row["id"] == first["id"], "Choose folders in this session");
        }
    }
    Ok(rows)
}

fn find<'a>(s: &str, terms: &'a [String]) -> Option<&'a str> {
    if terms.is_empty() {
        return None;
    }
    let mut lower = String::new();
    let mut previous = false;
    for c in s.chars() {
        if previous && c.is_uppercase() {
            lower.push(' ');
        }
        lower.extend(c.to_lowercase());
        previous = c.is_lowercase();
    }
    let lower = lower
        .replace("sign in", "signin")
        .replace("log in", "login");
    lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .find_map(|word| terms.iter().find(|t| word == *t).map(String::as_str))
}
fn analyse(root: &Path, map: &Value, book: &Value, key: &str, terms: &[String]) -> Result<Value> {
    let nodes = map["nodes"].as_array().context("Map unavailable")?;
    let mut partial = map["partial"] == true;
    let mut records = vec![];
    let mut examples = vec![];
    let mut warnings = vec![];
    for note in book["entries"].as_array().context("Memory unavailable")? {
        let node = nodes.iter().find(|n| n["path"] == note["path"]);
        let reason = if note["expired"] == true {
            continue;
        } else if note["conflict"] == true {
            Some("Conflicting guidance")
        } else if note["stale"] == true {
            Some("Project changed")
        } else if note["path"].is_string()
            && !node.is_some_and(|n| n["digest"].is_string() && n["digest"] == note["digest"])
        {
            Some("Source changed")
        } else {
            None
        };
        if let Some(reason) = reason {
            let mut added = vec![];
            let mut removed = vec![];
            if book["compareImports"] == true
                && let (Some(n), Some(old)) = (node, note["imports"].as_array())
            {
                let links = n["links"].as_array().context("Missing links")?;
                if !partial {
                    removed.extend(
                        old.iter()
                            .filter(|o| !links.iter().any(|l| &l["path"] == *o))
                            .take(4),
                    );
                }
                for link in links {
                    if !old.contains(&link["path"]) {
                        added.push(&link["path"]);
                    }
                }
            }
            added.truncate(4);
            warnings.push(json!({
                "topic":note["topic"], "reason":reason, "added":added,
                "removed":removed, "path":note["path"]
            }));
            continue;
        }
        if note["eligible"] == true {
            let mut entry = note.clone();
            entry
                .as_object_mut()
                .context("Invalid record")?
                .remove("history");
            records.push(entry);
        }
    }
    let mut remaining = 2 * 1024 * 1024usize;
    let mut inspected = 0;
    let mut scanned_bytes = 0;
    let mut graph = Vec::new();
    for node in nodes {
        let Some(path) = node["path"].as_str().filter(|s| files::validate(s).is_ok()) else {
            continue;
        };
        if inspected >= 128 || remaining == 0 {
            partial = true;
            break;
        }
        if !node["digest"].is_string() {
            partial = true;
            continue;
        }
        inspected += 1;
        let Ok(file) = files::read_bounded(root, path, remaining) else {
            partial = true;
            continue;
        };
        remaining = remaining.saturating_sub(file.text.len());
        if node["digest"] != source::fingerprint(file.text.as_bytes()) {
            partial = true;
            continue;
        }
        scanned_bytes += file.text.len();
        graph.push(node);
        let mut hit = find(path, terms).map(|w| (w, 1, path));
        for (i, line) in file.text.lines().enumerate() {
            if line.len() > 256 {
                partial |= !terms.is_empty() && hit.is_none();
                continue;
            }
            let line = line.trim();
            if let Some((kind, body)) = proposal(line) {
                if !book["entries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|e| e["path"] == path && e["kind"] == kind)
                    && examples.len() < 6
                {
                    examples.push(json!({
                        "path":path, "digest":node["digest"], "line":i+1,
                        "kind":kind, "note":body
                    }));
                }
                continue;
            }
            if hit.is_none_or(|(_, _, s)| s == path)
                && let Some(w) = find(line, terms)
            {
                hit = Some((w, i + 1, line));
            }
        }
        let name = path
            .rsplit('/')
            .next()
            .unwrap_or(path)
            .split('.')
            .next()
            .unwrap_or("");
        let entry = matches!(
            name,
            "main" | "app" | "index" | "server" | "lib" | "App" | "__main__"
        );
        if let Some((word, line, snippet)) =
            hit.or_else(|| (terms.is_empty() && entry).then_some(("entry point", 1, path)))
        {
            records.push(json!({
                "id":format!("source:{path}"), "kind":"Source", "eligible":true,
                "updated":0, "transient":true, "topic":path.replace(['/', '.', '-', '_'], " "),
                "path":path, "note":snippet, "line":line, "matched":word
            }));
        }
    }
    records.retain(|r| r["path"].is_null() || graph.iter().any(|n| n["path"] == r["path"]));
    let mut hits = vec![];
    if terms.is_empty() {
        if !records.iter().any(|r| r["kind"] == "Source") {
            let mut starts = graph.clone();
            starts.sort_by_key(|n| std::cmp::Reverse(n["links"].as_array().map_or(0, Vec::len)));
            for n in starts.into_iter().take(3) {
                let path = n["path"].as_str().context("Missing path")?;
                records.push(json!({
                    "id":format!("source:{path}"), "kind":"Source", "updated":0,
                    "topic":path, "path":path, "note":path, "line":1, "matched":"possible starting point"
                }));
            }
        }
        partial |= records.len() > 8;
        records.sort_by_key(|r| (r["kind"] != "Source", r["pinned"] != true));
        hits.extend(records.iter().take(8).cloned());
    } else {
        for h in knowledge::rank(key, &records, terms.join(" "))? {
            if let Some(n) = records.iter().find(|n| n["id"] == h["id"]) {
                let mut item = n.clone();
                item["matches"] = h["matches"].clone();
                hits.push(item);
            }
        }
        // Symbol names in camel case may not split into words in the notebook ranker.
        for item in records.iter().filter(|r| r["kind"] == "Source") {
            if hits.len() < 12 && !hits.iter().any(|h| h["id"] == item["id"]) {
                hits.push(item.clone())
            }
        }
    }
    partial |= records.iter().filter(|r| r["kind"] == "Source").count()
        > hits.iter().filter(|r| r["kind"] == "Source").count();
    Ok(json!({
        "nodes":graph, "partial":partial, "bytes":scanned_bytes, "hits":hits,
        "examples":examples, "warnings":warnings, "key":map["revisionKey"],
        "checked":map["observedAtMillis"], "revision":book["revision"]
    }))
}

fn proposal(line: &str) -> Option<(&'static str, &str)> {
    let comment = line
        .strip_prefix("//")
        .or_else(|| line.strip_prefix('#'))?
        .trim();
    for (prefix, kind) in [
        ("Decision:", "Decision"),
        ("Convention:", "Convention"),
        ("We chose ", "Decision"),
        ("Always ", "Convention"),
        ("Prefer ", "Convention"),
    ] {
        if comment.starts_with(prefix) && comment.len() > prefix.len() {
            return Some((kind, comment));
        }
    }
    None
}

pub async fn explore(db: &SharedDb, p: &Value) -> Result<Value> {
    let requested = p["scopes"]
        .as_array()
        .filter(|s| (1..=6).contains(&s.len()))
        .context("Choose one to six folders")?;
    let query = p["query"]
        .as_str()
        .filter(|q| q.len() <= 640 && q.chars().count() <= 160)
        .context("Shorten the question")?;
    let terms = concepts(query);
    ensure!(
        query.trim().is_empty() || !terms.is_empty(),
        "Name a component or behaviour"
    );
    // Construct read-only inputs. Never forward a client-supplied action or global scope.
    let inputs: Vec<_> = requested
        .iter()
        .map(|s| {
            json!({
                "action":"read",
                "sessionId":s["sessionId"],
                "projectRevision":s["projectRevision"],
                "generation":s["generation"],
                "folderId":s["folderId"]
            })
        })
        .collect();
    let check = || authorise(&db.lock().unwrap(), &inputs, &p["outcomeRevision"]);
    let rows = check()?;
    let authority = source::fingerprint(&serde_json::to_vec(&rows)?);
    if p["validateOnly"] == true {
        return Ok(json!({"authority":authority}));
    }
    static SEARCH: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = std::sync::Arc::new(SEARCH.try_acquire().context("Another search is running")?);
    let mut results = vec![];
    for (input, row) in inputs.iter().zip(&rows) {
        let map = super::read(db, input).await?;
        let scoped = workspace::scoped(row, input["folderId"].as_str())?;
        let path = Path::new(scoped["workspace"].as_str().context("Missing workspace")?);
        let root = std::fs::canonicalize(path)?;
        ensure!(dunce::simplified(&root) == path, "Folder moved");
        let book = knowledge::knowledge(&db.lock().unwrap(), input)?;
        let terms = terms.clone();
        let key = super::memory_key(row, input)?;
        let lease = permit.clone();
        let value = tokio::task::spawn_blocking(move || {
            let _lease = lease;
            analyse(&root, &map, &book, &key, &terms)
        })
        .await??;
        results.push(value);
    }
    ensure!(check()? == rows, "Access or guidance changed. Refresh.");
    ensure!(
        serde_json::to_vec(&results)?.len() <= 1024 * 1024,
        "Select fewer folders"
    );
    Ok(json!({"results":results,"authority":authority}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_matches_concepts_at_symbol_boundaries() {
        let terms = concepts("sign in");
        assert_eq!(find("const loginUser = true", &terms), Some("login"));
        assert_eq!(find("auth_token", &terms), Some("auth"));
        assert_eq!(find("author associated with this change", &terms), None);
    }
}
