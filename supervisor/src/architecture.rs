//! Read-only working copy inventory. Only resolved local references leave the supervisor.
use crate::{git, worker::SharedDb, workspace};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::Path,
    sync::Mutex,
    time::Duration,
};
use tokio::sync::Semaphore;

static SCAN: Semaphore = Semaphore::const_new(1);
const EXT: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mjs", "rs", "py", "go", "vue", "svelte",
];
const LIMIT: usize = 512;

pub async fn read(db: &SharedDb, p: &Value) -> Result<Value> {
    let lease = SCAN
        .try_acquire()
        .context("A map is already being prepared")?;
    let row = scope(&db.lock().unwrap(), p)?;
    let scoped = workspace::scoped(&row, p["folderId"].as_str())?;
    workspace::check_trusted_root(&scoped)?;
    let root =
        std::path::PathBuf::from(scoped["workspace"].as_str().context("Workspace required")?);
    let run = |args| git::run(&root, args, Duration::from_secs(4), true);
    let names = run(&["ls-files", "-z", "--cached"]).await?;
    let changes = run(&[
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--name-only",
        "-z",
        "HEAD",
        "--",
    ])
    .await?;
    tokio::task::spawn_blocking(move || {
        let _lease = lease;
        inventory(&root, &names, &changes)
    })
    .await?
}

fn valid(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 240
        && !path.contains(['\\', ':'])
        && !path.chars().any(char::is_control)
        && path.split('/').all(|part| {
            !matches!(
                part,
                "" | "." | ".." | ".git" | "node_modules" | "target" | "dist"
            )
        })
}
fn resolve<'a>(paths: &BTreeSet<&'a str>, source: &str, spec: &str) -> Option<&'a str> {
    if !spec.starts_with('.') || spec.len() > 240 {
        return None;
    }
    let mut pieces: Vec<_> = source.split('/').collect();
    pieces.pop();
    for part in spec.split('/') {
        match part {
            "." => {}
            ".." => {
                pieces.pop()?;
            }
            other => pieces.push(other),
        }
    }
    let base = pieces.join("/");
    if let Some(found) = paths.get(base.as_str()) {
        return Some(*found);
    }
    let base = base.strip_suffix(".js").unwrap_or(&base);
    for suffix in ["ts", "tsx", "js", "jsx", "mjs"] {
        for candidate in [format!("{base}.{suffix}"), format!("{base}/index.{suffix}")] {
            if let Some(found) = paths.get(candidate.as_str()) {
                return Some(*found);
            }
        }
    }
    None
}

// One generation of resolved references. No source bytes or absolute paths.
// The hash includes the inventory because adding a sibling can change resolution.
type Index = BTreeMap<[u8; 32], (Vec<Value>, bool)>;
static LAST: Mutex<Index> = Mutex::new(BTreeMap::new());

fn module<'a>(paths: &BTreeSet<&'a str>, source: &str, text: &str) -> Option<&'a str> {
    let name = text
        .strip_prefix("pub ")
        .or_else(|| text.strip_prefix("pub(crate) "))
        .unwrap_or(text)
        .strip_prefix("mod ")?
        .split_once(';')?
        .0
        .trim();
    if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
        return None;
    }
    let (dir, file) = source.rsplit_once('/').map_or(("", source), |(_, file)| {
        (&source[..source.len() - file.len()], file)
    });
    let prefix = match file {
        "lib.rs" | "main.rs" | "mod.rs" => dir.to_owned(),
        _ => format!("{}{}/", dir, file.strip_suffix(".rs")?),
    };
    paths
        .get(format!("{prefix}{name}.rs").as_str())
        .or_else(|| paths.get(format!("{prefix}{name}/mod.rs").as_str()))
        .copied()
}

fn references(paths: &BTreeSet<&str>, path: &str, bytes: &[u8]) -> (Vec<Value>, bool) {
    let mut links = Vec::new();
    let Ok(body) = std::str::from_utf8(bytes) else {
        return (links, true);
    };
    for (i, line) in body.lines().enumerate() {
        let text = line.trim_start();
        let target = if path.ends_with(".rs") {
            module(paths, path, text)
        } else {
            let clause = if let Some((_, spec)) = text.rsplit_once(" from ").filter(|_| {
                text.starts_with("import ")
                    || text.starts_with("export ")
                    || text.starts_with("} from ")
            }) {
                spec
            } else if let Some(spec) = text.strip_prefix("import ") {
                spec.trim_start()
            } else {
                continue;
            };
            let Some(quote) = clause.chars().next().filter(|c| matches!(c, '\'' | '"')) else {
                continue;
            };
            let Some((spec, _)) = clause[1..].split_once(quote) else {
                continue;
            };
            resolve(paths, path, spec)
        };
        if let Some(target) = target.filter(|t| *t != path) {
            if links.len() == 12 {
                return (links, true);
            }
            links.push(json!({"path":target,"line":i+1}));
        }
    }
    (links, false)
}
fn inventory(root: &Path, names: &[u8], changes: &[u8]) -> Result<Value> {
    let mut previous = std::mem::take(&mut *LAST.lock().unwrap());
    let result = index(root, names, changes, &mut previous);
    *LAST.lock().unwrap() = previous;
    result
}
fn index(root: &Path, names: &[u8], changes: &[u8], previous: &mut Index) -> Result<Value> {
    let mut next = Index::new();
    let mut seed = Sha256::new();
    seed.update(names);
    let mut packages = BTreeSet::new();
    let mut partial = false;
    let mut paths = BTreeSet::new();
    for raw in names.split(|b| *b == 0) {
        let Ok(path) = std::str::from_utf8(raw) else {
            partial = true;
            continue;
        };
        if let Some((
            dir,
            "package.json" | "Cargo.toml" | "go.mod" | "pyproject.toml" | "Dockerfile",
        )) = path.rsplit_once('/')
            && valid(dir)
            && packages.len() < LIMIT
        {
            packages.insert(dir);
        }
        if !path
            .rsplit_once('.')
            .is_some_and(|(_, ext)| EXT.contains(&ext))
        {
            continue;
        }
        if !valid(path) {
            partial = true;
            continue;
        }
        if paths.len() == LIMIT {
            partial = true;
            break;
        }
        paths.insert(path);
    }
    let dirty: BTreeSet<_> = changes.split(|b| *b == 0).collect();
    let mut nodes = Vec::new();
    let mut budget = 8 * 1024 * 1024u64;
    for path in &paths {
        let mut bytes = Vec::new();
        let cap = budget.min(65537);
        let mut links = Vec::new();
        let file = root.join(path);

        if !path.ends_with(".py") && !path.ends_with(".go") {
            let read = cap > 0
                && workspace::open_contained(root, &file)
                    .and_then(|f| Ok(f.take(cap).read_to_end(&mut bytes)?))
                    .is_ok();
            budget -= bytes.len() as u64;
            if !read {
                partial = true;
            } else {
                partial |= bytes.len() as u64 == cap;
                let key: [u8; 32] = seed
                    .clone()
                    .chain_update(path.as_bytes())
                    .chain_update([0])
                    .chain_update(&bytes)
                    .finalize()
                    .into();
                let (found, truncated) = previous
                    .remove(&key)
                    .unwrap_or_else(|| references(&paths, path, &bytes));
                partial |= truncated;
                links = found.clone();
                next.insert(key, (found, truncated));
            }
        }
        let package = path
            .rmatch_indices('/')
            .find_map(|(i, _)| packages.get(&path[..i]));
        nodes.push(json!({"path":path,"package":package,"changed":dirty.contains(path.as_bytes()),"links":links}));
    }
    *previous = next;
    let out = json!({"nodes":nodes,"partial":partial});
    ensure!(
        serde_json::to_vec(&out)?.len() < 900_000,
        "Map exceeds the response limit"
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incremental_scan_invalidates_links() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join("core"))?;
        let root = dunce::canonicalize(root)?;
        let file = root.join("core/lib.rs");
        std::fs::write(&file, "pub mod auth;")?;
        std::fs::write(root.join("core/auth.rs"), "")?;
        let mut cache = Index::new();
        let names = b"core/Cargo.toml\0core/lib.rs\0core/auth.rs\0";
        let first = index(&root, names, b"", &mut cache)?;
        let repeated = index(&root, names, b"", &mut cache)?;
        let removed = index(&root, b"core/lib.rs\0", b"", &mut cache)?;
        std::fs::write(&file, "pub mod data;")?;
        let edited = index(&root, names, b"core/lib.rs\0", &mut cache)?;
        std::fs::remove_dir_all(&root)?;
        assert_eq!(first, repeated);
        assert_eq!(first["nodes"][1]["package"], "core");
        assert_eq!(first["nodes"][1]["links"][0]["path"], "core/auth.rs");
        assert_eq!(removed["nodes"][0]["links"], json!([]));
        assert_eq!(edited["nodes"][1]["links"], json!([]));
        Ok(())
    }
    #[test]
    fn containment_and_resolution() {
        let paths = BTreeSet::from(["ui/a.ts", "ui/sub/index.tsx"]);
        assert_eq!(
            resolve(&paths, "ui/b.ts", "./sub"),
            Some("ui/sub/index.tsx")
        );
        assert_eq!(resolve(&paths, "ui/sub/b.ts", "../a.js"), Some("ui/a.ts"));
        assert_eq!(resolve(&paths, "ui/b.ts", "../../ui/a.ts"), None);
        for bad in ["/tmp/a.ts", "../x.rs", "a/../b.js", "C:/a.ts", "a\nb.ts"] {
            assert!(!valid(bad))
        }
    }

    #[test]
    fn source_is_local_and_imports_have_evidence() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let root = dunce::canonicalize(root)?;
        std::fs::write(
            root.join("a.ts"),
            "// sensitive fixture\nimport { x } from './b';",
        )?;
        std::fs::write(root.join("b.ts"), "export const x = 1")?;
        let snapshot = inventory(&root, b"a.ts\0b.ts\0", b"b.ts\0");
        std::fs::remove_dir_all(&root)?;
        let snapshot = snapshot?;
        assert_eq!(
            snapshot["nodes"][0]["links"],
            json!([{"path":"b.ts","line":2}])
        );
        assert_eq!(snapshot["nodes"][1]["changed"], true);
        assert!(!snapshot.to_string().contains("sensitive"));
        Ok(())
    }
}

fn scope(db: &crate::db::Db, p: &Value) -> Result<Value> {
    let id = p["sessionId"].as_str().context("Select a session")?;
    let row = db.get("sessions", id)?.context("Session unavailable")?;
    ensure!(
        row["lifecycle"] != "archived" && row["workspaceDiscarded"] != true,
        "Select an open session"
    );
    if row["projectContext"].is_object() {
        ensure!(
            p["folderId"].is_string() && p["projectRevision"] == row["projectContext"]["revision"],
            "Refresh the project first"
        );
    } else {
        ensure!(p["folderId"].is_null(), "Select an existing folder");
    }
    Ok(row)
}

// Project memories follow the source folder, including across isolated worktrees.
// A folder repointed at another repository must not inherit its predecessor's notes.
fn memory_key(row: &Value, p: &Value) -> Result<String> {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

    if let Some(project) = row["projectContext"].as_object() {
        let folder = project
            .get("folders")
            .and_then(Value::as_array)
            .and_then(|list| list.iter().find(|f| f["id"] == p["folderId"]))
            .context("Folder no longer available")?;
        let identity = (
            project
                .get("id")
                .and_then(Value::as_str)
                .context("Missing project")?,
            &folder["id"],
            folder["path"].as_str().context("Missing folder")?,
        );
        return Ok(format!(
            "architecture-project:{}",
            URL_SAFE_NO_PAD.encode(Sha256::digest(serde_json::to_vec(&identity)?))
        ));
    }
    Ok(format!(
        "architecture-session:{}",
        p["sessionId"].as_str().context("Missing session")?
    ))
}

pub fn memory(db: &crate::db::Db, p: &Value, save: bool) -> Result<Value> {
    let row = scope(db, p)?;
    let key = memory_key(&row, p)?;
    let current = db
        .get("presentation", &key)?
        .unwrap_or_else(|| json!({"revision":0,"pins":[],"decisions":[]}));
    if !save {
        return Ok(current);
    }
    let revision = current["revision"]
        .as_u64()
        .context("Invalid memory revision")?;
    ensure!(
        p["revision"] == revision,
        "Saved context changed. Reload before saving."
    );
    let pins = p["pins"].as_array().context("Choose files")?;
    let decisions = p["decisions"].as_array().context("Decisions required")?;
    ensure!(
        pins.len() <= 12 && decisions.len() <= 32,
        "Save up to 12 files and 32 decisions"
    );
    let mut seen = BTreeSet::new();
    for pin in pins {
        let path = pin.as_str().context("Invalid file")?;
        ensure!(
            valid(path) && seen.insert(path),
            "Choose unique relative files"
        );
    }
    seen.clear();
    let mut notes = Vec::new();
    for entry in decisions {
        let path = entry["path"].as_str().context("Select a file")?;
        ensure!(
            valid(path) && seen.insert(path),
            "Use one decision per file"
        );
        let note = crate::projects::note_text(entry.get("note"), 800, "decision")?
            .context("Enter a decision")?;
        notes.push(json!({"path":path,"note":note}));
    }
    let next = json!({"revision":revision.checked_add(1).context("Revision exhausted")?,"pins":pins,"decisions":notes});
    db.put("presentation", &key, &next)?;
    Ok(next)
}

#[cfg(test)]
mod memory_tests {
    use super::*;
    #[test]
    fn isolation_and_concurrent_edits() -> Result<()> {
        let db = crate::db::Db::open(Path::new(":memory:"))?;
        for (id, root) in [("a", "one"), ("b", "one"), ("c", "two")] {
            db.put("sessions",id,&json!({"projectContext":{"id":"project","revision":1,"folders":[{"id":"app","path":root}]}}))?;
        }
        let mut p = json!({"sessionId":"a","folderId":"app","projectRevision":1,"pins":["a.ts"],"decisions":[{"path":"a.ts","note":"Keep this local"}],"revision":0});
        let saved = memory(&db, &p, true)?;
        p["sessionId"] = json!("b");
        assert_eq!(memory(&db, &p, false)?, saved);
        assert!(memory(&db, &p, true).is_err());
        p["sessionId"] = json!("c");
        assert_eq!(memory(&db, &p, false)?["revision"], 0);
        p["pins"] = json!(["../escape"]);
        assert!(memory(&db, &p, true).is_err());
        p["pins"] = json!(["a.ts", "a.ts"]);
        assert!(memory(&db, &p, true).is_err());
        p["projectRevision"] = json!(0);
        assert!(memory(&db, &p, false).is_err());
        Ok(())
    }
}
