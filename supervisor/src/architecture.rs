//! Read-only working copy inventory. Only resolved local references leave the supervisor.
use crate::{git, worker::SharedDb, workspace};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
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

mod history;
pub(crate) mod intelligence;
mod knowledge;
mod studio_recall;
pub(crate) use knowledge::knowledge;
pub(crate) use studio_recall::recall;
mod source;
pub(crate) use source::source;
// One active scan and one waiting request for a folder or revision switch.
static ADMISSION: Semaphore = Semaphore::const_new(2);
static SCAN: Semaphore = Semaphore::const_new(1);
const EXT: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mjs", "rs", "py", "go", "vue", "svelte",
];
const LIMIT: usize = 512;

// A visit refers to the exact inventory shown. Never trust client-supplied
// fingerprints or require a potentially large inventory on the request channel.
pub async fn visit(db: &SharedDb, p: &Value) -> Result<Value> {
    ensure!(
        p["commit"].is_null() && p["global"] != true && p["files"].is_null(),
        "Choose a current local map"
    );
    knowledge::check_visit(&db.lock().unwrap(), p)?;
    let map = read(db, p).await?;
    ensure!(
        map["revisionKey"].is_string() && map["revisionKey"] == p["revisionKey"],
        "Map changed. Refresh before marking as reviewed."
    );
    let mut request = p.clone();
    let files: BTreeMap<_, _> = map["nodes"]
        .as_array()
        .context("Missing inventory")?
        .iter()
        .filter_map(|node| Some((node["path"].as_str()?, node["digest"].as_str()?)))
        .collect();
    ensure!(!files.is_empty(), "No mapped files to compare");
    request["files"] = json!(files);
    request["partial"] = map["partial"].clone();
    knowledge(&db.lock().unwrap(), &request)
}

pub async fn read(db: &SharedDb, p: &Value) -> Result<Value> {
    Ok(read_map(db, p, false).await?.0)
}

// Source buffers are separate from the serializable map and never enter the link cache.
async fn read_map(db: &SharedDb, p: &Value, capture: bool) -> Result<(Value, intelligence::Texts)> {
    let slot = ADMISSION
        .try_acquire()
        .context("A map is already being prepared")?;
    let lease = (slot, SCAN.acquire().await?);
    let row = scope(&db.lock().unwrap(), p)?;
    let scoped = workspace::scoped(&row, p["folderId"].as_str())?;
    workspace::check_trusted_root(&scoped)?;
    let root =
        std::path::PathBuf::from(scoped["workspace"].as_str().context("Workspace required")?);
    // Windows handle paths use the extended canonical prefix. Retain it for
    // containment checks, while Git simplifies the working directory itself.
    let canonical = std::fs::canonicalize(&root)?;
    ensure!(
        dunce::simplified(&canonical) == root,
        "Workspace moved during scan"
    );
    let root = canonical;
    let timeline = history::commits(&root).await?;
    let selected = p["commit"].as_str();
    ensure!(
        p["commit"].is_null()
            || selected.is_some_and(|hash| timeline.iter().any(|entry| entry["id"] == hash)),
        "Choose a recent commit in this repository"
    );
    let checks = history::checks(
        &db.lock().unwrap(),
        row["id"].as_str().context("Session ID missing")?,
        p["folderId"].as_str(),
    )?;
    let (mut result, validation, texts) = if let Some(commit) = selected {
        let tree = history::tree(&root, commit, !checks.is_empty()).await?;
        let state = history::validation(&checks, tree.fingerprint.as_deref(), true);
        let map = tokio::task::spawn_blocking(move || {
            let _lease = lease;
            let mut map = index(
                &root,
                &tree.names,
                &tree.changed,
                &mut Index::new(),
                Some(&tree.files),
                None,
            )?;
            if tree.partial {
                map["partial"] = json!(true);
            }
            Ok::<Value, anyhow::Error>(map)
        })
        .await??;
        (map, state, intelligence::Texts::default())
    } else {
        let run = |args| {
            git::run_with(
                &root,
                args,
                Duration::from_secs(4),
                git::Options {
                    read_only: true,
                    local_objects: true,
                    ..Default::default()
                },
            )
        };
        let names = run(&["ls-files", "-z", "--cached"]).await?;
        // An unborn branch has no base. Every staged source is new.
        let changes = if timeline.is_empty() {
            names.clone()
        } else {
            run(&[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--name-only",
                "-z",
                "HEAD",
                "--",
            ])
            .await?
        };
        let files = if checks.is_empty() {
            None
        } else {
            workspace::files_fingerprint(&root).await.ok()
        };
        let state = history::validation(&checks, files.as_deref(), false);
        let (map, texts) = tokio::task::spawn_blocking(move || {
            let _lease = lease;
            let mut texts = intelligence::Texts::default();
            let map = inventory(&root, &names, &changes, capture.then_some(&mut texts))?;
            Ok::<_, anyhow::Error>((map, texts))
        })
        .await??;
        (map, state, texts)
    };
    ensure!(
        scope(&db.lock().unwrap(), p)? == row,
        "Session changed. Refresh the map."
    );
    result["history"] = json!(timeline);
    result["commit"] = json!(selected);
    if let Some(commit) = selected {
        result["committedHere"] = json!(history::committed_here(
            &db.lock().unwrap(),
            row["id"].as_str().context("Session ID missing")?,
            p["folderId"].as_str(),
            commit
        )?);
    }
    result["validation"] = validation;
    result["observedAtMillis"] = json!(crate::db::now_ms());
    Ok((result, texts))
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
    if path.ends_with(".py") || path.ends_with(".go") {
        return (links, false);
    }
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
fn inventory(
    root: &Path,
    names: &[u8],
    changes: &[u8],
    texts: Option<&mut intelligence::Texts>,
) -> Result<Value> {
    let mut previous = std::mem::take(&mut *LAST.lock().unwrap());
    let result = index(root, names, changes, &mut previous, None, texts);
    *LAST.lock().unwrap() = previous;
    result
}
fn index(
    root: &Path,
    names: &[u8],
    changes: &[u8],
    previous: &mut Index,
    historical: Option<&BTreeMap<String, Vec<u8>>>,
    mut texts: Option<&mut intelligence::Texts>,
) -> Result<Value> {
    let mut next = Index::new();
    let mut seed = Sha256::new();
    seed.update(names);
    let mut packages = BTreeSet::new();
    let mut services = BTreeSet::new();
    let mut partial = false;
    let mut paths = BTreeSet::new();
    for raw in names.split(|b| *b == 0) {
        let Ok(path) = std::str::from_utf8(raw) else {
            partial = true;
            continue;
        };
        if services.len() < LIMIT
            && (path == "Dockerfile" || path.ends_with("/Dockerfile"))
            && valid(path)
        {
            services.insert(path.rsplit_once('/').map_or("", |(dir, _)| dir));
        }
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
    // A signal for changed observations, never a delivery fingerprint: the
    // source budget can truncate large files and omit files outside the map.
    let mut revision = seed.clone().chain_update(changes);
    let mut output_budget = 800_000usize;
    for path in &paths {
        let mut bytes = Vec::new();
        let cap = budget.min(65537);
        let mut links = Vec::new();
        let file = root.join(path);

        let mut lines = 0;
        let mut digest = None;
        {
            let read = if let Some(files) = historical {
                files.get(*path).is_some_and(|data| {
                    bytes.extend_from_slice(&data[..data.len().min(cap as usize)]);
                    cap > 0
                })
            } else {
                cap > 0
                    && workspace::open_contained(root, &file)
                        .and_then(|f| Ok(f.take(cap).read_to_end(&mut bytes)?))
                        .is_ok()
            };
            budget -= bytes.len() as u64;
            if !read {
                partial = true;
            } else {
                partial |= bytes.len() as u64 == cap;
                if historical.is_none()
                    && (bytes.len() as u64) < cap
                    && !bytes.contains(&0)
                    && std::str::from_utf8(&bytes).is_ok()
                {
                    digest = Some(source::fingerprint(&bytes));
                }
                lines = bytes.iter().filter(|b| **b == b'\n').count()
                    + usize::from(!bytes.is_empty() && !bytes.ends_with(b"\n"));
                let key: [u8; 32] = seed
                    .clone()
                    .chain_update(path.as_bytes())
                    .chain_update([0])
                    .chain_update(&bytes)
                    .finalize()
                    .into();
                revision.update(key);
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
        let service = path
            .rmatch_indices('/')
            .find_map(|(i, _)| services.get(&path[..i]))
            .or_else(|| services.get(""));
        let node = json!({"digest":digest,"path":path,"lines":lines,"service":service,"package":package,"changed":dirty.contains(path.as_bytes()),"links":links});
        let Some(remaining) = output_budget.checked_sub(serde_json::to_vec(&node)?.len() + 1)
        else {
            partial = true;
            break;
        };
        output_budget = remaining;
        if let Some(texts) = texts.as_deref_mut()
            && node["digest"].is_string()
        {
            texts.capture(path, bytes);
        }
        nodes.push(node);
    }
    *previous = next;
    Ok(
        json!({"nodes":nodes,"partial":partial,"revisionKey":URL_SAFE_NO_PAD.encode(revision.finalize())}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incremental_scan_invalidates_links() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join("core"))?;
        let root = std::fs::canonicalize(root)?;
        let file = root.join("core/lib.rs");
        std::fs::write(&file, "pub mod auth;")?;
        std::fs::write(root.join("core/auth.rs"), "")?;
        let mut cache = Index::new();
        let names = b"core/Cargo.toml\0core/Dockerfile\0core/lib.rs\0core/auth.rs\0";
        let first = index(&root, names, b"", &mut cache, None, None)?;
        let repeated = index(&root, names, b"", &mut cache, None, None)?;
        let removed = index(&root, b"core/lib.rs\0", b"", &mut cache, None, None)?;
        std::fs::write(&file, "pub mod data;")?;
        let edited = index(&root, names, b"core/lib.rs\0", &mut cache, None, None)?;
        std::fs::remove_dir_all(&root)?;
        assert_eq!(first, repeated);
        assert_ne!(first["revisionKey"], removed["revisionKey"]);
        assert_ne!(first["revisionKey"], edited["revisionKey"]);
        assert_eq!(first["nodes"][1]["package"], "core");
        assert_eq!(first["nodes"][1]["service"], "core");
        assert_eq!(first["nodes"][1]["lines"], 1);
        assert_eq!(first["nodes"][1]["links"][0]["path"], "core/auth.rs");
        assert_eq!(removed["nodes"][0]["links"], json!([]));
        assert_eq!(edited["nodes"][1]["links"], json!([]));
        Ok(())
    }
    #[test]
    fn dense_map_is_bounded_and_incremental() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let root = std::fs::canonicalize(root)?;
        let result = (|| -> Result<()> {
            let mut files = Vec::new();
            let mut source = String::new();
            for i in 0..12 {
                source.push_str(&format!("import './m{i}';\n"))
            }
            source.push_str(&"// test\n".repeat(500));
            for i in 0..600 {
                let name = format!("m{i}.ts");
                std::fs::write(root.join(&name), &source)?;
                files.extend_from_slice(name.as_bytes());
                files.push(0);
            }
            let mut cache = Index::new();
            for pass in 0..3 {
                let start = std::time::Instant::now();
                let map = index(&root, &files, b"", &mut cache, None, None)?;
                let elapsed = start.elapsed();
                let bytes = serde_json::to_vec(&map)?.len();
                eprintln!("dense map {pass}: {elapsed:?}, {bytes} bytes");
                assert_eq!(map["partial"], true);
                assert_eq!(map["nodes"].as_array().unwrap().len(), LIMIT);
                assert!(bytes < 810_000 && cache.len() <= LIMIT);
            }
            Ok(())
        })();
        std::fs::remove_dir_all(root)?;
        result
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
        let root = std::fs::canonicalize(root)?;
        std::fs::write(
            root.join("a.ts"),
            "// sensitive fixture\nimport { x } from './b';",
        )?;
        std::fs::write(root.join("b.ts"), "export const x = 1")?;
        let snapshot = inventory(&root, b"a.ts\0b.ts\0", b"b.ts\0", None);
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

pub(crate) fn scope(db: &crate::db::Db, p: &Value) -> Result<Value> {
    let id = p["sessionId"].as_str().context("Select a session")?;
    // Project only the fields needed for authority. Never clone the transcript on a scan.
    let raw: String =
        db.0.query_row(
            "SELECT json_object('id',id,'workspace',json_extract(value,'$.workspace'),
        'projectContext',json_extract(value,'$.projectContext'),
        'managedWorkspace',json_extract(value,'$.managedWorkspace'),
        'managedWorkspaces',json_extract(value,'$.managedWorkspaces'))
        FROM sessions WHERE id=?1 AND json_extract(value,'$.lifecycle')!='archived'
        AND COALESCE(json_extract(value,'$.workspaceDiscarded'),0)=0",
            [id],
            |r| r.get(0),
        )
        .context("Select an open session")?;
    let row: Value = serde_json::from_str(&raw)?;
    if row["projectContext"].is_object() {
        ensure!(
            p["folderId"].is_string() && p["projectRevision"] == row["projectContext"]["revision"],
            "Refresh the project first"
        );
        let id = row["projectContext"]["id"]
            .as_str()
            .context("Missing project")?;
        let current = db
            .get("presentation", &format!("project:{id}"))?
            .context("Project no longer available")?;
        ensure!(
            current["revision"] == p["projectRevision"]
                && memory_key(&json!({"projectContext":current}), p)? == memory_key(&row, p)?,
            "Project changed. Refresh the session folders first."
        );
    } else {
        ensure!(p["folderId"].is_null(), "Select an existing folder");
    }
    Ok(row)
}

// Project memories follow the source folder, including across isolated worktrees.
// A folder repointed at another repository must not inherit its predecessor's notes.
fn memory_key(row: &Value, p: &Value) -> Result<String> {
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
            db.put("sessions",id,&json!({"lifecycle":"connected","projectContext":{"id":"project","revision":1,"folders":[{"id":"app","path":root}]}}))?;
        }
        db.put(
            "presentation",
            "project:project",
            &db.get("sessions", "a")?.unwrap()["projectContext"],
        )?;
        let mut p = json!({"sessionId":"a","folderId":"app","projectRevision":1,"pins":["a.ts"],"decisions":[{"path":"a.ts","note":"Keep this local"}],"revision":0});
        let saved = memory(&db, &p, true)?;
        p["sessionId"] = json!("b");
        assert_eq!(memory(&db, &p, false)?, saved);
        assert!(memory(&db, &p, true).is_err());
        p["sessionId"] = json!("c");
        assert!(memory(&db, &p, false).is_err());
        db.put(
            "presentation",
            "project:project",
            &db.get("sessions", "c")?.unwrap()["projectContext"],
        )?;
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
