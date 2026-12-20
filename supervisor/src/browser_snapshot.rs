//! Read an exact, bounded static preview from Git objects. No checkout, build,
//! repository script or conversion filter is run to prepare these assets.
use crate::{SharedDb, browser_reproduction, git};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use lascoria_runtime::browser_recipe::ReplayResult;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, sync::Mutex, time::Instant};
use tokio::time::{Duration, timeout};
use uuid::Uuid;

const FILE_LIMIT: usize = 64;
const BYTES_LIMIT: usize = 4 * 1024 * 1024;
const GIT_DEADLINE: Duration = Duration::from_secs(3);

const GRANT_TIME: Duration = Duration::from_secs(100);
static GRANT: Mutex<Option<Grant>> = Mutex::new(None);

struct Grant {
    id: Uuid,
    session: String,
    check: Uuid,
    folder: String,
    base: String,
    head: String,
    created: Instant,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VerifiedResult {
    run_id: Uuid,
    session_id: String,
    before: ReplayResult,
    after: ReplayResult,
}

fn grants() -> Result<std::sync::MutexGuard<'static, Option<Grant>>> {
    GRANT
        .lock()
        .map_err(|_| anyhow::anyhow!("Preview receipts are unavailable"))
}

pub(crate) fn receipt_key(session: &str) -> String {
    format!("browser-reproduction-verified:{session}")
}

#[derive(Serialize)]
struct Asset {
    path: String,
    base64: String,
}

#[derive(Serialize)]
pub(crate) struct Snapshot {
    commit: String,
    assets: Vec<Asset>,
}

pub(crate) fn directory(value: &str) -> Result<&str> {
    if value == "." {
        return Ok("");
    }
    ensure!(
        value.len() <= 240 && value.split('/').all(valid_part),
        "Choose a repository-relative folder such as public or ."
    );
    Ok(value)
}

fn valid_part(part: &str) -> bool {
    !part.is_empty()
        && !part.starts_with('.')
        && part.len() <= 128
        && part
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}

fn object_id(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) async fn snapshot(root: &Path, commit: &str, folder: &str) -> Result<Snapshot> {
    ensure!(object_id(commit), "Preview commit is invalid");
    let tree = if folder.is_empty() {
        format!("{commit}^{{tree}}")
    } else {
        format!("{commit}:{folder}")
    };
    let files = git::run(
        root,
        &["--no-replace-objects", "ls-tree", "-r", "-z", "-l", &tree],
        GIT_DEADLINE,
        true,
    )
    .await
    .context("The selected folder must exist in this commit")?;
    let mut entries = Vec::new();
    let mut bytes = 0usize;
    for row in files.split(|b| *b == 0).filter(|row| !row.is_empty()) {
        let row = std::str::from_utf8(row).context("Preview paths must be UTF-8")?;
        let (metadata, path) = row.split_once('\t').context("Invalid Git tree entry")?;
        if path.split('/').any(|part| part.starts_with('.')) {
            continue;
        }
        ensure!(
            entries.len() < FILE_LIMIT,
            "Preview folder has more than 64 visible files"
        );
        ensure!(
            path.len() <= 300 && path.split('/').all(valid_part),
            "Preview folder contains an unsupported path"
        );
        let mut fields = metadata.split_ascii_whitespace();
        ensure!(
            matches!(fields.next(), Some("100644" | "100755")) && fields.next() == Some("blob"),
            "Preview assets must be regular committed files"
        );
        let object = fields
            .next()
            .filter(|value| object_id(value))
            .context("Invalid Git blob")?;
        let size: usize = fields.next().context("Git blob size missing")?.parse()?;
        ensure!(
            size <= 1024 * 1024
                && fields.next().is_none()
                && bytes
                    .checked_add(size)
                    .is_some_and(|sum| sum <= BYTES_LIMIT),
            "Committed preview exceeds 1 MiB per file or 4 MiB in total"
        );
        bytes += size;
        entries.push((path, object, size));
    }
    ensure!(
        entries.iter().any(|(path, _, _)| *path == "index.html"),
        "Choose a committed static folder with an index.html"
    );
    let mut input = Vec::with_capacity(entries.len() * 65);
    for (_, object, _) in &entries {
        input.extend_from_slice(object.as_bytes());
        input.push(b'\n');
    }
    let blobs = git::run_with_limit(
        root,
        &["--no-replace-objects", "cat-file", "--batch"],
        GIT_DEADLINE,
        git::Options {
            input: Some(&input),
            read_only: true,
            ..Default::default()
        },
        BYTES_LIMIT + FILE_LIMIT * 96,
    )
    .await?;
    let mut remaining = blobs.as_slice();
    let mut assets = Vec::with_capacity(entries.len());
    for (path, object, size) in entries {
        let header = format!("{object} blob {size}\n");
        remaining = remaining
            .strip_prefix(header.as_bytes())
            .context("Git blob header changed")?;
        let (content, rest) = remaining
            .split_at_checked(size)
            .context("Git blob size changed")?;
        remaining = rest
            .strip_prefix(b"\n")
            .context("Git blob was incomplete")?;
        assets.push(Asset {
            path: path.to_owned(),
            base64: STANDARD.encode(content),
        });
    }
    ensure!(remaining.is_empty(), "Unexpected Git blob data");
    Ok(Snapshot {
        commit: commit.to_owned(),
        assets,
    })
}

pub(crate) fn route(url: &str) -> Result<String> {
    let url = crate::browser::preview(url)?;
    let mut path = url.path().to_owned();
    ensure!(
        !path.starts_with("//"),
        "Use a preview path on the linked local origin"
    );
    if let Some(fragment) = url.fragment() {
        path.push('#');
        path.push_str(fragment);
    }
    Ok(path)
}

pub(crate) async fn prepare(db: &SharedDb, params: &Value) -> Result<Value> {
    let session = params["sessionId"]
        .as_str()
        .context("Fix session required")?;
    let folder = directory(
        params["folder"]
            .as_str()
            .context("Choose a committed preview folder")?,
    )?;
    let (row, check) = {
        let store = db
            .lock()
            .map_err(|_| anyhow::anyhow!("Session storage unavailable"))?;
        let row = store
            .get("sessions", session)?
            .context("Fix session unavailable")?;
        let id: Uuid = serde_json::from_value(row["browserReproductionId"].clone())
            .context("No browser check is linked to this session")?;
        let check = browser_reproduction::get(&store, id)?;
        (row, check)
    };
    ensure!(
        row["workspaceDiscarded"] != true,
        "The fix worktree was discarded"
    );
    crate::workspace::local_idle(db, &row)?;
    crate::workspace::check_trusted_root(&row)?;
    let root = Path::new(
        row["workspace"]
            .as_str()
            .context("Fix workspace unavailable")?,
    );
    let base = row["managedWorkspace"]["base"]
        .as_str()
        .context("The original commit is unavailable")?;
    let head = crate::workspace::git(root, &["rev-parse", "HEAD"]).await?;
    let head = head.trim();
    ensure!(
        base != head,
        "Commit the fix in this worktree before comparing revisions"
    );
    let path = route(&check.url)?;
    let (before, after) = timeout(Duration::from_secs(15), async {
        Ok::<_, anyhow::Error>((
            snapshot(root, base, folder).await?,
            snapshot(root, head, folder).await?,
        ))
    })
    .await
    .context("The committed browser preview took too long to prepare")??;
    let run_id = Uuid::new_v4();
    grants()?.replace(Grant {
        id: run_id,
        session: session.to_owned(),
        check: check.id,
        folder: if folder.is_empty() {
            ".".into()
        } else {
            folder.into()
        },
        base: before.commit.clone(),
        head: after.commit.clone(),
        created: Instant::now(),
    });
    Ok(json!({"runId":run_id,"path":path,"recipe":check.recipe,"before":before,"after":after}))
}

pub(crate) fn record(db: &SharedDb, params: &Value) -> Result<Value> {
    let input: VerifiedResult = serde_json::from_value(params.clone())?;
    let grant = {
        let mut slot = grants()?;
        ensure!(
            slot.as_ref().is_some_and(|grant| {
                grant.id == input.run_id
                    && grant.session == input.session_id
                    && grant.created.elapsed() < GRANT_TIME
            }),
            "The committed preview expired. Run the comparison again"
        );
        slot.take().context("The committed preview expired")?
    };
    let store = db
        .lock()
        .map_err(|_| anyhow::anyhow!("Session storage unavailable"))?;
    let row = store
        .get("sessions", &grant.session)?
        .context("Fix session unavailable")?;
    ensure!(
        row["browserReproductionId"] == json!(grant.check)
            && row["lifecycle"] != "archived"
            && row["workspaceDiscarded"] != true,
        "The fix session changed while comparing the previews"
    );
    let check = browser_reproduction::get(&store, grant.check)?;
    ensure!(
        input.before.matches(&check.recipe) && input.after.matches(&check.recipe),
        "The preview receipts do not match the recorded check"
    );
    let result = json!({
        "id":grant.check,"ownerSessionId":check.session_id,"sessionId":grant.session,
        "folder":grant.folder,"checkedAtMillis":crate::db::now_ms(),
        "before":{"commit":grant.base,"result":input.before},
        "after":{"commit":grant.head,"result":input.after},
    });
    store.put("presentation", &receipt_key(&grant.session), &result)?;
    for (side, label) in [("before", "Baseline"), ("after", "After change")] {
        crate::insights::receipt(
            &store,
            &grant.session,
            None,
            grant.id,
            label,
            if result[side]["result"]["outcome"] == "passed" {
                "completed"
            } else {
                "failed"
            },
        );
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn browser_route_keeps_hash_navigation_without_changing_origin() -> Result<()> {
        assert_eq!(
            route("http://localhost:3000/app#checkout")?,
            "/app#checkout"
        );
        assert!(route("http://localhost:3000//elsewhere.invalid").is_err());
        Ok(())
    }

    #[tokio::test]
    async fn preview_uses_committed_bytes_and_refuses_unsafe_or_unbounded_trees() -> Result<()> {
        let root = std::env::temp_dir().join(format!("lascoria-static-{}", Uuid::new_v4()));
        fs::create_dir(&root)?;
        let test = async {
            let run = |args: &'static [&'static str]| crate::workspace::git(&root, args);
            run(&["init", "-q"]).await?;
            fs::create_dir(root.join("public"))?;
            fs::write(root.join("public/index.html"), "committed")?;
            fs::write(root.join("index.html"), "root")?;
            fs::write(root.join(".gitignore"), "private.html")?;
            run(&["add", "public/index.html", "index.html", ".gitignore"]).await?;
            run(&[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=qa@example.invalid",
                "commit",
                "-qm",
                "fixture",
            ])
            .await?;
            let rev = run(&["rev-parse", "HEAD"]).await?;
            fs::write(root.join("public/index.html"), "unsaved")?;
            fs::write(root.join("public/private.html"), "untracked")?;
            let preview = snapshot(&root, rev.trim(), "public").await?;
            assert_eq!(preview.assets.len(), 1);
            assert_eq!(STANDARD.decode(&preview.assets[0].base64)?, b"committed");
            let root_preview = snapshot(&root, rev.trim(), "").await?;
            assert!(
                root_preview
                    .assets
                    .iter()
                    .any(|asset| asset.path == "index.html")
            );
            assert!(
                root_preview
                    .assets
                    .iter()
                    .all(|asset| !asset.path.starts_with('.'))
            );
            assert!(snapshot(&root, "HEAD", "public").await.is_err());
            assert!(directory("../outside").is_err());
            assert!(directory(r"C:\outside").is_err());
            assert!(directory("public//child").is_err());
            Ok::<_, anyhow::Error>(())
        }
        .await;
        crate::test_cleanup::finish(&root, test).await
    }
}
