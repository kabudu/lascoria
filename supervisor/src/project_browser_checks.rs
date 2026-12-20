//! Project-owned browser journeys. A saved recipe has an independent lifetime
//! from the session that recorded it.
use crate::{SharedDb, browser_reproduction, browser_snapshot, db::Db, workspace};
use anyhow::{Context, Result, ensure};
use lascoria_runtime::browser_recipe::{Recipe, ReplayResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fmt::Write as _,
    io::Write as _,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Instant,
};
use tokio::time::{Duration, timeout};
use uuid::Uuid;

const PROJECT_LIMIT: i64 = 24;
const VERSION_LIMIT: u32 = 8;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Promote {
    id: Uuid,
    project_id: Uuid,
    project_revision: u64,
    folder_id: Uuid,
    reproduction_id: Uuid,
    fix_session_id: Uuid,
    name: String,
    directory: String,
    expected_version: Option<u32>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Check {
    id: Uuid,
    project_id: Uuid,
    folder_id: Uuid,
    name: String,
    directory: String,
    path: String,
    recipe: Recipe,
    version: u32,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
    project_id: Uuid,
    check_id: Uuid,
    session_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunResult {
    run_id: Uuid,
    result: ReplayResult,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CancelRun {
    run_id: Uuid,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Revision {
    commit: String,
    tree: String,
    dirty: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    session_id: Uuid,
    check_version: u32,
    run_id: Uuid,
    commit: String,
    tree: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checked_at_millis: Option<u128>,
    result: ReplayResult,
}

struct Plan {
    id: Uuid,
    target: Target,
    version: u32,
    revision: Revision,
    created: Instant,
}

const RUN_LIMIT: usize = 4;
const RUN_LIFETIME: Duration = Duration::from_secs(55);
static RUNS: Mutex<Vec<Plan>> = Mutex::new(Vec::new());

fn lock_db(db: &SharedDb) -> Result<std::sync::MutexGuard<'_, Db>> {
    db.lock()
        .map_err(|_| anyhow::anyhow!("Project checks are unavailable"))
}

fn plans() -> Result<std::sync::MutexGuard<'static, Vec<Plan>>> {
    RUNS.lock()
        .map_err(|_| anyhow::anyhow!("Project check is unavailable"))
}

fn prefix(project: Uuid) -> String {
    format!("project-browser-check:{project}:")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Remove {
    project_id: Uuid,
    check_id: Uuid,
    version: u32,
}

fn remove(db: &Db, input: Remove) -> Result<Value> {
    let id = key(input.project_id, input.check_id);
    let Some(saved) = db.get("presentation", &id)? else {
        return Ok(json!({"removed":true}));
    };
    ensure!(
        saved["version"] == input.version,
        "The check changed. Refresh before removing it."
    );
    let prefix = format!(
        "project-browser-receipt:{}:{}:",
        input.project_id, input.check_id
    );
    let transaction = db.0.unchecked_transaction()?;
    transaction.execute(
        "DELETE FROM presentation WHERE id = ?1 OR (id >= ?2 AND id < ?3)",
        rusqlite::params![id, prefix, format!("{prefix}~")],
    )?;
    transaction.commit()?;
    Ok(json!({"removed":true}))
}

fn key(project: Uuid, check: Uuid) -> String {
    format!("{}{check}", prefix(project))
}

fn list(db: &Db, project: Uuid) -> Result<Vec<Check>> {
    let mut query = db.0.prepare(
        "SELECT value FROM presentation WHERE id >= ?1 AND id < ?2 ORDER BY rowid LIMIT ?3",
    )?;
    let start = prefix(project);
    let end = format!("{start}~");
    query
        .query_map(rusqlite::params![start, end, PROJECT_LIMIT], |row| {
            row.get::<_, String>(0)
        })?
        .map(|row| Ok(serde_json::from_str(&row?)?))
        .collect()
}

fn project_folder(db: &Db, project_id: Uuid, folder_id: Uuid) -> Result<(Value, PathBuf)> {
    let project = db
        .get("presentation", &format!("project:{project_id}"))?
        .context("Saved project unavailable")?;
    let folder = project["folders"]
        .as_array()
        .and_then(|folders| folders.iter().find(|entry| entry["id"] == json!(folder_id)))
        .and_then(|entry| entry["path"].as_str())
        .map(PathBuf::from)
        .context("That folder is no longer in this project")?;
    Ok((project, folder))
}

async fn git_directory(workspace: &Path) -> Result<PathBuf> {
    let canonical = dunce::canonicalize(workspace).context("The Git repository is unavailable")?;
    ensure!(
        canonical.is_dir() && canonical == workspace,
        "The project folder changed"
    );
    let paths = read_git(
        workspace,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
        ],
    )
    .await?;
    let mut paths = std::str::from_utf8(&paths)?.lines();
    let top = paths
        .next()
        .context("The Git repository root is unavailable")?;
    let common = paths.next().context("The Git repository is unavailable")?;
    ensure!(
        dunce::canonicalize(top)? == canonical && paths.next().is_none(),
        "Choose the Git repository root for this project folder"
    );
    dunce::canonicalize(common).context("The Git repository is unavailable")
}

fn passing_comparison_worktree(store: &Db, input: &Promote) -> Result<PathBuf> {
    let session_id = input.fix_session_id.to_string();
    let fixed = store
        .get("sessions", &session_id)?
        .context("Fix session unavailable")?;
    let proof = store
        .get("presentation", &browser_snapshot::receipt_key(&session_id))?
        .context("Compare the committed previews before saving this check")?;
    ensure!(
        fixed["browserReproductionId"] == json!(input.reproduction_id)
            && fixed["lifecycle"] != "archived"
            && fixed["workspaceDiscarded"] != true
            && proof["id"] == json!(input.reproduction_id)
            && proof["after"]["result"]["outcome"] == "passed"
            && proof["folder"] == input.directory,
        "Use the committed site folder from a passing fix comparison"
    );
    workspace::check_trusted_root(&fixed)?;
    let managed = &fixed["managedWorkspace"]["path"];
    ensure!(
        managed == &fixed["workspace"],
        "The comparison's isolated worktree changed"
    );
    Ok(PathBuf::from(
        managed
            .as_str()
            .context("The fix worktree is unavailable")?,
    ))
}

async fn promote(db: &SharedDb, input: Promote) -> Result<Value> {
    let name = crate::session_names::validate(Some(&json!(input.name)))?;
    ensure!(!name.is_empty(), "Name this project check");
    let directory = browser_snapshot::directory(&input.directory)?;
    let version = input
        .expected_version
        .unwrap_or(0)
        .checked_add(1)
        .filter(|version| *version <= VERSION_LIMIT)
        .context("This check has eight versions. Save the new definition as a separate check.")?;
    let (check, target, fixed_worktree) = {
        let store = lock_db(db)?;
        let (project, folder) = project_folder(&store, input.project_id, input.folder_id)?;
        ensure!(
            project["revision"] == input.project_revision,
            "Project changed. Refresh its folders."
        );
        let fixed_worktree = passing_comparison_worktree(&store, &input)?;
        let source = browser_reproduction::get(&store, input.reproduction_id)?;
        let path = browser_snapshot::route(&source.url)?;
        (
            Check {
                id: input.id,
                project_id: input.project_id,
                folder_id: input.folder_id,
                name,
                directory: if directory.is_empty() {
                    ".".into()
                } else {
                    directory.into()
                },
                path,
                recipe: source.recipe,
                version,
            },
            folder,
            fixed_worktree,
        )
    };
    ensure!(
        git_directory(&fixed_worktree).await? == git_directory(&target).await?,
        "Choose the project folder that contains this check's repository"
    );
    let store = lock_db(db)?;
    let (current, folder) = project_folder(&store, input.project_id, input.folder_id)?;
    ensure!(
        current["revision"] == input.project_revision && folder == target,
        "Project changed. Refresh its folders."
    );
    ensure!(
        passing_comparison_worktree(&store, &input)? == fixed_worktree,
        "The fix worktree changed. Compare the fix again."
    );
    let id = key(check.project_id, check.id);
    let value = serde_json::to_value(check)?;
    if let Some(saved) = store.get("presentation", &id)? {
        if saved == value {
            return Ok(saved);
        }
        ensure!(
            saved["version"].as_u64() == input.expected_version.map(u64::from)
                && saved["folderId"] == json!(input.folder_id),
            "The check changed. Refresh the project before saving another version."
        );
    } else {
        ensure!(input.expected_version.is_none(), "The check was removed");
        ensure!(
            list(&store, input.project_id)?.len() < PROJECT_LIMIT as usize,
            "This project already has 24 browser checks"
        );
    }
    store.put("presentation", &id, &value)?;
    Ok(value)
}

fn load_target(db: &Db, target: &Target) -> Result<(Check, Value)> {
    let check: Check = serde_json::from_value(
        db.get("presentation", &key(target.project_id, target.check_id))?
            .context("Saved project check unavailable")?,
    )?;
    check.recipe.validate()?;
    let (_, folder) = project_folder(db, target.project_id, check.folder_id)?;
    let session = db
        .get("sessions", &target.session_id.to_string())?
        .context("Project session unavailable")?;
    ensure!(
        session["projectContext"]["id"] == json!(target.project_id)
            && session["lifecycle"] != "archived"
            && session["workspaceDiscarded"] != true,
        "Choose a current isolated session in this project"
    );
    let row = workspace::scoped(&session, Some(&check.folder_id.to_string()))?;
    ensure!(
        row["managedWorkspace"]["source"]
            .as_str()
            .is_some_and(|path| Path::new(path) == folder),
        "This session has no isolated worktree for the check's project folder"
    );
    Ok((check, row))
}

async fn read_git(root: &Path, args: &[&str]) -> Result<Vec<u8>> {
    crate::git::run(root, args, Duration::from_secs(4), true).await
}

async fn revision(root: &Path, directory: &str) -> Result<Revision> {
    let directory = browser_snapshot::directory(directory)?;
    let commit = String::from_utf8(read_git(root, &["rev-parse", "HEAD"]).await?)?
        .trim()
        .to_owned();
    let reference = if directory.is_empty() {
        format!("{commit}^{{tree}}\n")
    } else {
        format!("{commit}:{directory}\n")
    };
    let info = crate::git::run_with_limit(
        root,
        &[
            "--no-replace-objects",
            "cat-file",
            "--batch-check=%(objectname) %(objecttype)",
        ],
        Duration::from_secs(4),
        crate::git::Options {
            read_only: true,
            input: Some(reference.as_bytes()),
            ..Default::default()
        },
        1024,
    )
    .await?;
    let tree = std::str::from_utf8(&info)?
        .trim_end()
        .strip_suffix(" tree")
        .context("Choose a committed preview folder")?
        .to_owned();
    let paths = if directory.is_empty() { "." } else { directory };
    let options = crate::git::Options {
        read_only: true,
        literal_pathspecs: true,
        ..Default::default()
    };
    let status = crate::git::run_with(
        root,
        &[
            "status",
            "--porcelain=v1",
            "--untracked-files=normal",
            "--",
            paths,
        ],
        Duration::from_secs(4),
        options,
    )
    .await?;
    let tracked = crate::git::run_with(
        root,
        &["ls-files", "-v", "-z", "--", paths],
        Duration::from_secs(4),
        options,
    )
    .await?;
    let hidden = tracked.split(|byte| *byte == 0).any(|entry| {
        entry
            .first()
            .is_some_and(|tag| !tag.is_ascii_uppercase() || *tag == b'S')
    });
    Ok(Revision {
        commit,
        tree,
        dirty: !status.is_empty() || hidden,
    })
}

fn receipt_prefix(target: &Target) -> String {
    format!(
        "project-browser-receipt:{}:{}:{}:",
        target.project_id, target.check_id, target.session_id
    )
}

fn receipt_key(target: &Target, version: u32) -> String {
    format!("{}{version:04}", receipt_prefix(target))
}

fn receipts(db: &Db, target: &Target) -> Result<Vec<Receipt>> {
    let start = receipt_prefix(target);
    let end = format!("{start}~");
    let mut query = db.0.prepare(
        "SELECT value FROM presentation WHERE id >= ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3",
    )?;
    query
        .query_map(rusqlite::params![start, end, VERSION_LIMIT], |row| {
            row.get::<_, String>(0)
        })?
        .map(|row| Ok(serde_json::from_str(&row?)?))
        .collect()
}

async fn prepare_run(db: &SharedDb, target: Target) -> Result<Value> {
    let (check, row) = {
        let store = lock_db(db)?;
        load_target(&store, &target)?
    };
    workspace::local_idle(db, &row)?;
    workspace::check_trusted_root(&row)?;
    let root = Path::new(
        row["workspace"]
            .as_str()
            .context("Isolated worktree unavailable")?,
    );
    let revision = revision(root, &check.directory).await?;
    ensure!(
        !revision.dirty,
        "Commit the preview files before running this check"
    );
    let folder = browser_snapshot::directory(&check.directory)?;
    let snapshot = timeout(
        Duration::from_secs(12),
        browser_snapshot::snapshot(root, &revision.commit, folder),
    )
    .await
    .context("The committed browser preview took too long to prepare")??;
    let id = Uuid::new_v4();
    let mut active = plans()?;
    active.retain(|plan| plan.created.elapsed() < RUN_LIFETIME);
    ensure!(
        active.len() < RUN_LIMIT,
        "Browser checks are busy. Try again shortly."
    );
    active.push(Plan {
        id,
        target,
        version: check.version,
        revision,
        created: Instant::now(),
    });
    Ok(json!({"runId":id,"path":check.path,"recipe":check.recipe,"snapshot":snapshot}))
}

fn take_plan(active: &mut Vec<Plan>, id: Uuid) -> Option<Plan> {
    active.retain(|plan| plan.created.elapsed() < RUN_LIFETIME);
    let index = active.iter().position(|plan| plan.id == id)?;
    Some(active.swap_remove(index))
}

fn finish_run(db: &Db, input: RunResult) -> Result<Value> {
    let plan =
        take_plan(&mut *plans()?, input.run_id).context("Project check expired. Run it again")?;
    let (check, _) = load_target(db, &plan.target)?;
    ensure!(
        check.version == plan.version && input.result.matches(&check.recipe),
        "The saved check changed during replay"
    );
    let receipt = Receipt {
        session_id: plan.target.session_id,
        check_version: check.version,
        run_id: plan.id,
        commit: plan.revision.commit,
        tree: plan.revision.tree,
        checked_at_millis: Some(crate::db::now_ms()),
        result: input.result,
    };
    let value = serde_json::to_value(receipt)?;
    db.put(
        "presentation",
        &receipt_key(&plan.target, check.version),
        &value,
    )?;
    crate::insights::receipt(
        db,
        &plan.target.session_id.to_string(),
        None,
        plan.id,
        "Project check",
        if value["result"]["outcome"] == "passed" {
            "completed"
        } else {
            "failed"
        },
    );
    Ok(value)
}

fn freshness(check_version: u32, current: &Revision, prior: Option<&Receipt>) -> &'static str {
    if current.dirty {
        return "uncommitted";
    }
    match prior {
        None => "missing",
        Some(receipt) if receipt.check_version != check_version => "checkChanged",
        Some(receipt) if receipt.tree != current.tree => "previewChanged",
        Some(_) => "current",
    }
}

async fn inspect(db: &SharedDb, target: Target) -> Result<Value> {
    let (check, row, history) = {
        let store = lock_db(db)?;
        let (check, row) = load_target(&store, &target)?;
        let history = receipts(&store, &target)?;
        (check, row, history)
    };
    workspace::check_trusted_root(&row)?;
    let root = Path::new(
        row["workspace"]
            .as_str()
            .context("Isolated worktree unavailable")?,
    );
    let current = revision(root, &check.directory).await?;
    Ok(json!({
        "commit":current.commit,"receipt":history.first(),
        "freshness":freshness(check.version, &current, history.first()),
        "history":history,
    }))
}

fn playwright(check: &Check) -> Result<String> {
    ensure!(
        check.path.starts_with('/') && !check.path.starts_with("//") && !check.path.contains('\\'),
        "This check needs a local page path before exporting"
    );
    let mut out = String::from("import { expect, test } from '@playwright/test';\n\n");
    writeln!(
        out,
        "// Set Playwright baseURL to the local preview for this test."
    )?;
    writeln!(
        out,
        "test({}, async ({{ page, baseURL }}) => {{",
        serde_json::to_string(&check.name)?
    )?;
    writeln!(
        out,
        "  if (!baseURL) throw new Error('Set a local preview baseURL.');"
    )?;
    writeln!(
        out,
        "  const target = new URL({}, baseURL);",
        serde_json::to_string(&check.path)?
    )?;
    writeln!(
        out,
        "  if (!['http:', 'https:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {{"
    )?;
    writeln!(
        out,
        "    throw new Error('This browser check requires a local preview.');"
    )?;
    writeln!(out, "  }}")?;
    writeln!(out, "  await page.goto(target.href);")?;
    writeln!(
        out,
        "  const expected = page.getByText({}, {{ exact: true }}).filter({{ visible: true }}).first();",
        serde_json::to_string(check.recipe.expected())?
    )?;
    writeln!(out, "  await expect(expected).toBeHidden();")?;
    for (index, step) in check.recipe.steps().iter().enumerate() {
        let escaped: String = step
            .chars()
            .flat_map(|c| {
                [
                    '\\', '^', '$', '.', '|', '?', '*', '+', '(', ')', '[', ']', '{', '}',
                ]
                .contains(&c)
                .then_some('\\')
                .into_iter()
                .chain(std::iter::once(c))
            })
            .collect();
        let source = serde_json::to_string(&format!("^{escaped}$"))?;
        let name = format!("button{}", index + 1);
        writeln!(
            out,
            "  const {name} = page.locator('button:visible:not([type=reset i]):not([form]):not(form button)').filter({{ hasText: new RegExp({source}) }});"
        )?;
        writeln!(out, "  await expect({name}).toHaveCount(1);")?;
        writeln!(out, "  await expect({name}).toBeEnabled();")?;
        writeln!(out, "  await {name}.click();")?;
    }
    writeln!(out, "  await expect(expected).toBeVisible();\n}});")?;
    Ok(out)
}

fn export_source(db: &Db, params: &Value) -> Result<String> {
    let project: Uuid =
        serde_json::from_value(params["projectId"].clone()).context("Project required")?;
    let id: Uuid =
        serde_json::from_value(params["checkId"].clone()).context("Browser check required")?;
    let check: Check = serde_json::from_value(
        db.get("presentation", &key(project, id))?
            .context("Saved project check unavailable")?,
    )?;
    ensure!(
        params["version"] == check.version,
        "The saved check changed. Preview the latest version."
    );
    check.recipe.validate()?;
    playwright(&check)
}

fn export_file(content: String, params: &Value) -> Result<Value> {
    let path = params["path"]
        .as_str()
        .context("Choose where to save the test")?;
    ensure!(
        path.to_ascii_lowercase().ends_with(".spec.ts"),
        "Save this test as a .spec.ts file"
    );
    let (parent, destination) = crate::data::destination(&lascoria_runtime::state_dir(), path)?;
    crate::data::publish(
        &parent,
        &destination,
        |output| Ok(output.write_all(content.as_bytes())?),
        |written| {
            ensure!(
                std::fs::read(written)? == content.as_bytes(),
                "The test was not written completely"
            );
            Ok(())
        },
    )?;
    Ok(json!({"saved":true}))
}

pub(crate) async fn handle(db: &SharedDb, operation: &str, params: &Value) -> Result<Value> {
    match operation {
        "browser/projectCheckExportPreview" => {
            let store = lock_db(db)?;
            Ok(json!({"content":export_source(&store, params)?}))
        }
        "browser/projectCheckExport" => {
            let content = {
                let store = lock_db(db)?;
                export_source(&store, params)?
            };
            let params = params.clone();
            tokio::task::spawn_blocking(move || export_file(content, &params)).await?
        }
        "browser/projectCheckList" => {
            let project: Uuid =
                serde_json::from_value(params["projectId"].clone()).context("Project required")?;
            let store = lock_db(db)?;
            Ok(json!({"checks":list(&store, project)?}))
        }
        "browser/projectCheckRemove" => {
            let store = lock_db(db)?;
            remove(&store, serde_json::from_value(params.clone())?)
        }
        "browser/projectCheckPromote" => promote(db, serde_json::from_value(params.clone())?).await,
        "browser/projectCheckPrepare" => {
            prepare_run(db, serde_json::from_value(params.clone())?).await
        }
        "browser/projectCheckResult" => {
            let store = lock_db(db)?;
            finish_run(&store, serde_json::from_value(params.clone())?)
        }
        "browser/projectCheckCancel" => {
            let cancel: CancelRun = serde_json::from_value(params.clone())?;
            take_plan(&mut *plans()?, cancel.run_id);
            Ok(json!({"cancelled":true}))
        }
        "browser/projectCheckStatus" => inspect(db, serde_json::from_value(params.clone())?).await,
        _ => anyhow::bail!("Unsupported project browser check"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelling_a_replay_frees_its_slot_and_prevents_a_late_receipt() {
        let target = Target {
            project_id: Uuid::new_v4(),
            check_id: Uuid::new_v4(),
            session_id: Uuid::new_v4(),
        };
        let mut active: Vec<_> = (0..RUN_LIMIT)
            .map(|_| Plan {
                id: Uuid::new_v4(),
                target: target.clone(),
                version: 1,
                revision: Revision {
                    commit: "commit".into(),
                    tree: "tree".into(),
                    dirty: false,
                },
                created: Instant::now(),
            })
            .collect();
        let id = active[0].id;
        assert!(take_plan(&mut active, id).is_some());
        assert_eq!(active.len(), RUN_LIMIT - 1);
        assert!(take_plan(&mut active, id).is_none());
    }

    #[test]
    fn unchanged_preview_files_remain_current_but_uncommitted_or_changed_inputs_do_not() {
        let receipt = Receipt {
            session_id: Uuid::new_v4(),
            check_version: 2,
            run_id: Uuid::new_v4(),
            commit: "original".into(),
            tree: "tree-a".into(),
            checked_at_millis: None,
            result: ReplayResult::Passed { completed: 1 },
        };
        let mut revision = Revision {
            commit: "integrated".into(),
            tree: "tree-a".into(),
            dirty: false,
        };
        assert_eq!(freshness(2, &revision, Some(&receipt)), "current");
        assert_eq!(freshness(3, &revision, Some(&receipt)), "checkChanged");
        revision.tree = "tree-b".into();
        assert_eq!(freshness(2, &revision, Some(&receipt)), "previewChanged");
        revision.dirty = true;
        assert_eq!(freshness(2, &revision, Some(&receipt)), "uncommitted");
    }

    #[tokio::test]
    async fn project_run_pins_git_content_and_rejects_other_project_sessions() -> Result<()> {
        let root =
            std::env::temp_dir().join(format!("lascoria-project-browser-{}", Uuid::new_v4()));
        std::fs::create_dir(&root)?;
        let test = async {
            let root = dunce::canonicalize(&root)?;
            let run = |args: &'static [&'static str]| workspace::git(&root, args);
            run(&["init", "-q"]).await?;
            std::fs::create_dir(root.join("public"))?;
            std::fs::write(root.join("public/index.html"), "<button>Save</button>")?;
            run(&["add", "public/index.html"]).await?;
            run(&["-c", "user.name=Fixture", "-c", "user.email=qa@example.invalid", "commit", "-qm", "fixture"]).await?;
            let db = std::sync::Arc::new(Mutex::new(Db::open(Path::new(":memory:"))?));
            let project_id = Uuid::new_v4();
            let folder_id = Uuid::new_v4();
            let check_id = Uuid::new_v4();
            let session_id = Uuid::new_v4();
            let other = Uuid::new_v4();
            let check = Check {
                id: check_id,
                project_id,
                folder_id,
                name: "Checkout".into(),
                directory: "public".into(),
                path: "/".into(),
                recipe: Recipe::new(vec!["Save".into()], "Saved".into())?,
                version: 1,
            };
            {
                let store = db.lock().unwrap();
                store.put("presentation", &format!("project:{project_id}"), &json!({
                    "revision":1,"folders":[{"id":folder_id,"path":root}]
                }))?;
                store.put("presentation", &key(project_id, check_id), &serde_json::to_value(check)?)?;
                let mut session = json!({
                    "id":session_id,"workspace":root,"lifecycle":"connected",
                    "projectContext":{"id":project_id,"revision":1,"folders":[{"id":folder_id,"path":root}]},
                    "managedWorkspaces":[{"folderId":folder_id,"source":root,"path":root}],
                });
                store.put("sessions", &session_id.to_string(), &session)?;
                session["id"] = json!(other);
                session["projectContext"]["id"] = json!(Uuid::new_v4());
                store.put("sessions", &other.to_string(), &session)?;
            }
            let mut target = Target { project_id, check_id, session_id:other };
            assert!(prepare_run(&db, target.clone()).await.is_err());
            target.session_id = session_id;
            let prepared = prepare_run(&db, target.clone()).await?;
            let run_id: Uuid = serde_json::from_value(prepared["runId"].clone())?;
            finish_run(&db.lock().unwrap(), RunResult {
                run_id,
                result: ReplayResult::Failed { completed: 1 },
            })?;
            let status = inspect(&db, target.clone()).await?;
            assert_eq!(status["freshness"], "current");
            assert_eq!(status["receipt"]["result"]["outcome"], "failed");
            {
                let store = db.lock().unwrap();
                store.put("presentation", &format!("project:{project_id}"), &json!({
                    "revision":2,"name":"Renamed project","folders":[{"id":folder_id,"path":root}]
                }))?;
            }
            assert_eq!(inspect(&db, target.clone()).await?["freshness"], "current");
            assert!(git_directory(&root.join("public")).await.is_err());
            assert!(revision(&root, "public/index.html").await.is_err());
            std::fs::write(root.join("public/index.html"), "<button>Fix</button>")?;
            assert_eq!(inspect(&db, target.clone()).await?["freshness"], "uncommitted");
            assert!(prepare_run(&db, target).await.is_err());
            Ok::<_, anyhow::Error>(())
        }.await;
        std::fs::remove_dir_all(&root)?;
        test
    }

    #[test]
    fn saving_requires_the_latest_passing_comparison_for_that_folder() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let input = Promote {
            project_id: Uuid::new_v4(),
            project_revision: 1,
            folder_id: Uuid::new_v4(),
            id: Uuid::new_v4(),
            fix_session_id: Uuid::new_v4(),
            reproduction_id: Uuid::new_v4(),
            directory: "public".into(),
            name: "Checkout".into(),
            expected_version: None,
        };
        let session = input.fix_session_id.to_string();
        let key = browser_snapshot::receipt_key(&session);
        let source = dunce::canonicalize(std::env::current_dir()?)?;
        db.put(
            "sessions",
            &session,
            &json!({"browserReproductionId":input.reproduction_id,"workspace":source,"managedWorkspace":{"path":source}}),
        )?;
        let mut proof = json!({
            "id":input.reproduction_id,
            "folder":"public",
            "after":{"result":{"outcome":"passed"}},
        });
        db.put("presentation", &key, &proof)?;
        assert_eq!(passing_comparison_worktree(&db, &input)?, source);
        proof["after"]["result"]["outcome"] = json!("failed");
        db.put("presentation", &key, &proof)?;
        assert!(passing_comparison_worktree(&db, &input).is_err());
        Ok(())
    }

    #[test]
    fn portable_test_quotes_labels_and_refuses_external_paths() -> Result<()> {
        let mut check = Check {
            id: Uuid::new_v4(),
            folder_id: Uuid::new_v4(),
            project_id: Uuid::new_v4(),
            name: "Save \"as\"".into(),
            directory: "public".into(),
            path: "/".into(),
            recipe: Recipe::new(vec!["Save (new)".into()], "Saved".into())?,
            version: 1,
        };
        let source = playwright(&check)?;
        assert!(source.contains(r#"test("Save \"as\"", async"#));
        assert!(source.contains(r#"new RegExp("^Save \\(new\\)$")"#));
        assert!(source.contains("requires a local preview"));
        check.path = "//elsewhere.invalid/".into();
        assert!(playwright(&check).is_err());
        Ok(())
    }

    #[test]
    fn keys_scope_project_checks_to_their_project() -> Result<()> {
        let db = Db::open(Path::new(":memory:"))?;
        let project_id = Uuid::new_v4();
        let check = Check {
            id: Uuid::new_v4(),
            folder_id: Uuid::new_v4(),
            project_id,
            name: "Checkout".into(),
            directory: "public".into(),
            path: "/".into(),
            recipe: Recipe::new(vec!["Save".into()], "Saved".into())?,
            version: 1,
        };
        db.put(
            "presentation",
            &key(project_id, check.id),
            &serde_json::to_value(&check)?,
        )?;
        assert_eq!(list(&db, project_id)?[0].recipe, check.recipe);
        let receipt_target = Target {
            project_id,
            check_id: check.id,
            session_id: Uuid::new_v4(),
        };
        let receipt_id = receipt_key(&receipt_target, check.version);
        db.put("presentation", &receipt_id, &json!({"fixture":true}))?;
        let other_project = Uuid::new_v4();
        assert!(list(&db, other_project)?.is_empty());
        remove(
            &db,
            Remove {
                project_id: other_project,
                check_id: check.id,
                version: 1,
            },
        )?;
        assert!(db.get("presentation", &receipt_id)?.is_some());
        assert!(
            remove(
                &db,
                Remove {
                    project_id,
                    check_id: check.id,
                    version: 2
                }
            )
            .is_err()
        );
        remove(
            &db,
            Remove {
                project_id,
                check_id: check.id,
                version: 1,
            },
        )?;
        assert!(db.get("presentation", &receipt_id)?.is_none());
        assert!(list(&db, project_id)?.is_empty());
        Ok(())
    }
}
