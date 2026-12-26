//! An explicit, ephemeral comparison. Each folder keeps its own notebook and trust boundary.
use super::{knowledge, source, studio_recall};
use crate::{db::Db, mission::outcome, studio::files, worker::SharedDb};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Texts {
    files: BTreeMap<String, String>,
    bytes: usize,
}
impl Texts {
    pub(super) fn capture(&mut self, path: &str, bytes: Vec<u8>) {
        if self.files.len() >= 128
            || self.bytes + bytes.len() > 2 * 1024 * 1024
            || files::validate(path).is_err()
        {
            return;
        }
        if let Ok(text) = String::from_utf8(bytes) {
            self.bytes += text.len();
            self.files.insert(path.into(), text);
        }
    }
}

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
    let query = normalize(query);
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
        .map(|p| {
            studio_recall::check_generation(db, p)?;
            knowledge::exploration_scope(db, p)
        })
        .collect::<Result<Vec<_>>>()?;
    let first = &rows[0];
    let cross = rows
        .iter()
        .any(|r| r["projectContext"]["id"] != first["projectContext"]["id"]);
    let mut sessions = BTreeMap::new();
    let mut keys = BTreeSet::new();
    for (row, input) in rows.iter().zip(inputs) {
        ensure!(
            keys.insert(super::memory_key(row, input)?),
            "Select each folder once"
        );
        if cross {
            outcome::check_link(db, revision, &row["projectContext"])?;
            let previous = sessions.insert(row["projectContext"]["id"].as_str(), &row["id"]);
            ensure!(
                previous.is_none_or(|id| id == &row["id"]),
                "Choose one session per project"
            );
        } else {
            ensure!(row["id"] == first["id"], "Choose folders in this session");
        }
    }
    Ok(rows)
}

fn normalize(s: &str) -> String {
    let mut lower = String::new();
    let mut chars = s.chars().peekable();
    let mut previous = ' ';
    while let Some(c) = chars.next() {
        if c.is_uppercase()
            && (previous.is_lowercase()
                || (previous.is_uppercase() && chars.peek().is_some_and(|x| x.is_lowercase())))
            || previous.is_ascii_digit() != c.is_ascii_digit()
        {
            lower.push(' ');
        }
        lower.extend(c.to_lowercase());
        previous = c;
    }
    lower
        .replace("sign in", "signin")
        .replace("log in", "login")
}
fn find<'a>(s: &str, terms: &'a [String]) -> Option<&'a str> {
    if terms.is_empty() {
        return None;
    }
    normalize(s)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .find_map(|word| terms.iter().find(|t| word == *t).map(String::as_str))
}
fn analyse(texts: &Texts, map: &Value, book: &Value, key: &str, terms: &[String]) -> Result<Value> {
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
        } else if note["path"].is_string() && !node.is_some_and(|n| n["digest"].is_string()) {
            Some("Source unavailable")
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
                    if !old.contains(&link["path"]) && !added.contains(&&link["path"]) {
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
    let mut graph = Vec::new();
    for node in nodes {
        let Some(path) = node["path"].as_str().filter(|s| files::validate(s).is_ok()) else {
            partial = true;
            continue;
        };
        graph.push(node);
        let text = texts.files.get(path);
        partial |= text.is_none();
        if !node["digest"].is_string() {
            continue;
        }
        let mut hit = None;
        let mut comment = None;
        for (i, line) in text.into_iter().flat_map(|t| t.lines()).enumerate() {
            if line.len() > 256 {
                partial |= !terms.is_empty() && hit.is_none();
                continue;
            }
            let line = line.trim();
            if book["examplesAllowed"] == true
                && examples.len() < 6
                && let Some((kind, body)) = proposal(line)
                && !book["entries"].as_array().into_iter().flatten().any(|e| {
                    e["path"] == path
                        && e["kind"] == kind
                        && e["expired"] != true
                        && e["note"]
                            .as_str()
                            .is_some_and(|n| n.trim().eq_ignore_ascii_case(body))
                })
            {
                examples.push(json!({
                    "path":path, "digest":node["digest"], "line":i+1,
                    "kind":kind, "note":body
                }));
            }
            if hit.is_none()
                && let Some(w) = find(line, terms)
            {
                if line.starts_with("//") || line.starts_with('#') {
                    comment.get_or_insert((w, i + 1, line));
                } else {
                    hit = Some((w, i + 1, line));
                }
            }
        }
        let hit = hit
            .or(comment)
            .or_else(|| find(path, terms).map(|w| (w, 1, path)));
        let name = path
            .rsplit('/')
            .next()
            .unwrap_or(path)
            .split('.')
            .next()
            .unwrap_or("");
        let entry = !path
            .split(['/', '.', '-', '_'])
            .any(|s| matches!(s, "test" | "tests" | "spec" | "specs"))
            && matches!(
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
        let ranked = knowledge::ranked(key, &records, terms.join(" "), 13)?;
        partial |= ranked.len() > 12;
        for h in ranked.into_iter().take(12) {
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
        "nodes":graph, "partial":partial, "bytes":texts.bytes,"scanned":texts.files.len(), "hits":hits,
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
            let body = if prefix.ends_with(':') {
                comment[prefix.len()..].trim()
            } else {
                comment
            };
            return (!body.is_empty()).then_some((kind, body));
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
    let lock = || {
        db.lock()
            .map_err(|_| anyhow::anyhow!("Session unavailable"))
    };
    let check = || authorise(&*lock()?, &inputs, &p["outcomeRevision"]);
    let rows = check()?;
    let authority = source::fingerprint(&serde_json::to_vec(&rows)?);
    if p["validateOnly"] == true {
        return Ok(json!({"authority":authority}));
    }
    static SEARCH: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = std::sync::Arc::new(SEARCH.try_acquire().context("Another search is running")?);
    let mut budget = 1024usize * 1024 - 256;
    let mut results = vec![];
    for (input, row) in inputs.iter().zip(&rows) {
        let (map, texts) = super::read_map(db, input, true).await?;
        let mut book = if row["allowNotes"] == true {
            knowledge::knowledge(&*lock()?, input)?
        } else {
            json!({"entries":[],"revision":0})
        };
        book["examplesAllowed"] = json!(row["allowExamples"] == true && row["allowNotes"] == true);
        let terms = terms.clone();
        let key = super::memory_key(row, input)?;
        let lease = permit.clone();
        let value = tokio::task::spawn_blocking(move || {
            let _lease = lease;
            analyse(&texts, &map, &book, &key, &terms)
        })
        .await??;
        budget = budget
            .checked_sub(serde_json::to_vec(&value)?.len() + 1)
            .context("Select fewer folders")?;
        results.push(value);
    }
    ensure!(check()? == rows, "Access or guidance changed. Refresh.");
    Ok(json!({"results":results,"authority":authority}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn graph_survives_text_budget_and_oversize_sources() -> Result<()> {
        let mut texts = Texts::default();
        let mut nodes = vec![];
        for i in 0..130 {
            let path = format!("a{i}.ts");
            texts.capture(&path, b"export const login = true;".to_vec());
            nodes.push(json!({"path":path,"digest":"safe","links":[]}));
        }
        nodes.push(json!({"path":"big.ts","digest":null,"links":[{"path":"a129.ts","line":1}]}));
        let map = json!({"nodes":nodes});
        let book = json!({"entries":[{"path":"a129.ts","digest":"safe","eligible":true,"id":"d","updated":1,"kind":"Decision","note":"login"},
            {"path":"big.ts","digest":"old","topic":"Large file"}]});
        let result = analyse(&texts, &map, &book, "test", &concepts("authentication"))?;
        assert_eq!(texts.files.len(), 128);
        assert_eq!(result["nodes"].as_array().unwrap().len(), 131);
        assert_eq!(result["warnings"][0]["reason"], "Source unavailable");
        assert_eq!(result["partial"], true);
        assert!(
            result["hits"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["id"] == "d")
        );
        Ok(())
    }
    #[test]
    fn search_matches_concepts_at_symbol_boundaries() {
        assert_eq!(
            find("verifyToken", &concepts("verifyToken")),
            Some("verify")
        );
        let terms = concepts("sign in");
        assert_eq!(find("const loginUser = true", &terms), Some("login"));
        assert_eq!(find("OIDCProvider", &terms), Some("oidc"));
        assert_eq!(find("SSOClient", &terms), Some("sso"));
        assert_eq!(find("oauth2Client", &terms), Some("oauth"));
        assert_eq!(find("auth_token", &terms), Some("auth"));
        assert_eq!(find("author associated with this change", &terms), None);
    }
}
