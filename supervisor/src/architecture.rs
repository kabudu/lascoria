//! Read-only working copy inventory. Only resolved local references leave the supervisor.
use crate::{git, worker::SharedDb, workspace};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{collections::BTreeSet, io::Read, path::Path, time::Duration};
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
    let id = p["sessionId"].as_str().context("Select a session")?;
    let row = db
        .lock()
        .unwrap()
        .get("sessions", id)?
        .context("Session unavailable")?;
    ensure!(
        row["lifecycle"] != "archived" && row["workspaceDiscarded"] != true,
        "Select an open session"
    );
    if row["projectContext"].is_object() {
        ensure!(
            p["folderId"].is_string() && p["projectRevision"] == row["projectContext"]["revision"],
            "Refresh the project first"
        );
    }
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
fn inventory(root: &Path, names: &[u8], changes: &[u8]) -> Result<Value> {
    let mut partial = false;
    let mut paths = BTreeSet::new();
    for raw in names.split(|b| *b == 0) {
        let Ok(path) = std::str::from_utf8(raw) else {
            partial = true;
            continue;
        };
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
        if cap == 0
            || workspace::open_contained(root, &file)
                .and_then(|f| Ok(f.take(cap).read_to_end(&mut bytes)?))
                .is_err()
        {
            budget -= bytes.len() as u64;
            partial = true;
        } else {
            if bytes.len() as u64 == cap {
                partial = true
            }
            budget -= bytes.len() as u64;
            if path.ends_with(".rs") || path.ends_with(".py") || path.ends_with(".go") {
                bytes.clear();
            }
            for (i, line) in String::from_utf8_lossy(&bytes).lines().enumerate() {
                let text = line.trim_start();
                if !(text.starts_with("import ")
                    || text.starts_with("export ")
                    || text.starts_with("} from "))
                {
                    continue;
                }
                let Some(spec) = text.split(['\'', '"']).nth(1) else {
                    continue;
                };
                if let Some(target) = resolve(&paths, path, spec).filter(|t| t != path) {
                    if links.len() == 12 {
                        partial = true;
                        break;
                    }
                    links.push(json!({"path":target,"line":i+1}));
                }
            }
        }

        nodes.push(json!({"path":path,"changed":dirty.contains(path.as_bytes()),"links":links}));
    }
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
