//! Reclaims only named, app-owned disposable data and Git worktrees retained in removal receipts.
use crate::{db::Db, git};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, Metadata},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime},
};
use tokio::task::spawn_blocking;

const LIMIT: usize = 24;
const ENTRIES: usize = 25_000;
const DAY: Duration = Duration::from_secs(86_400);
static CLEANUP: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static WORKTREE_REFERENCES: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

pub fn workspace_reference() -> Result<tokio::sync::RwLockReadGuard<'static, ()>> {
    WORKTREE_REFERENCES
        .try_read()
        .context("Storage cleanup is removing a worktree. Try again in a moment.")
}

#[derive(Clone)]
enum Kind {
    Worktree { source: PathBuf, branch: String },
    Browser,
    Muse,
}

struct Candidate {
    path: PathBuf,
    kind: Kind,
    bytes: u64,
    id: String,
}

impl Candidate {
    fn preview(&self) -> Value {
        let (kind, label) = match &self.kind {
            Kind::Worktree { branch, .. } => ("worktrees", branch.as_str()),
            Kind::Browser => ("browser", "Retired browser check files"),
            Kind::Muse => ("muse", "Interrupted Muse Code download"),
        };
        json!({"id":self.id,"kind":kind,"label":label,"path":self.path,"bytes":self.bytes})
    }
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn plain_dir(path: &Path) -> Result<PathBuf> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_dir() && !linked(&meta),
        "Folder is not a plain directory"
    );
    Ok(dunce::canonicalize(path)?)
}

fn direct_child(parent: &Path, path: &Path) -> Result<PathBuf> {
    let path = plain_dir(path)?;
    ensure!(
        path.parent() == Some(parent),
        "Folder is outside Lascoria storage"
    );
    Ok(path)
}

fn size_and_stamp(path: &Path, directory: bool) -> Result<(u64, String, SystemTime)> {
    let mut entries = BTreeMap::new();
    let mut pending = vec![path.to_path_buf()];
    let mut total = 0_u64;
    let mut latest = SystemTime::UNIX_EPOCH;
    let deadline = Instant::now() + Duration::from_millis(900);
    #[cfg(unix)]
    let device = {
        use std::os::unix::fs::MetadataExt;
        fs::symlink_metadata(path)?.dev()
    };
    while let Some(item) = pending.pop() {
        ensure!(Instant::now() < deadline, "File listing timed out");
        ensure!(
            entries.len() + pending.len() < ENTRIES,
            "File listing exceeds the cleanup budget"
        );
        let meta = fs::symlink_metadata(&item)?;
        ensure!(!linked(&meta), "A file or folder is linked");
        let modified = meta.modified()?;
        latest = latest.max(modified);
        let name = item.strip_prefix(path)?;
        if meta.is_dir() && directory {
            for child in fs::read_dir(&item)? {
                ensure!(
                    entries.len() + pending.len() < ENTRIES,
                    "File listing exceeds the cleanup budget"
                );
                pending.push(child?.path());
            }
        } else {
            ensure!(meta.is_file(), "Unsupported file type");
            total = total
                .checked_add(meta.len())
                .context("File size exceeds the cleanup budget")?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            ensure!(meta.dev() == device, "Mounted data is retained");
            ensure!(
                !meta.is_file() || meta.nlink() == 1,
                "Hard-linked data is retained"
            );
        }
        let created = meta.created().ok();
        #[cfg(unix)]
        let identity = {
            use std::os::unix::fs::MetadataExt;
            (meta.ino(), meta.ctime(), meta.ctime_nsec())
        };
        #[cfg(not(unix))]
        let identity = ();
        entries.insert(
            name.to_path_buf(),
            (meta.is_dir(), meta.len(), modified, created, identity),
        );
    }
    let mut digest = Sha256::new();
    for entry in entries {
        digest.update(format!("{entry:?}\n"));
    }
    Ok((total, hex(&digest.finalize()), latest))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn candidate(path: PathBuf, kind: Kind, fingerprint: &str) -> Result<Candidate> {
    let directory = !matches!(kind, Kind::Muse);
    let (bytes, stamp, latest) = size_and_stamp(&path, directory)?;
    if matches!(kind, Kind::Browser) {
        ensure!(
            latest.elapsed().is_ok_and(|age| age >= DAY),
            "Browser files are recent"
        );
    }
    let id = hex(&Sha256::digest(format!("{path:?}\n{fingerprint}\n{stamp}")));
    Ok(Candidate {
        path,
        kind,
        bytes,
        id,
    })
}

async fn read_git(root: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8(
        git::run(root, args, Duration::from_secs(2), true).await?,
    )?)
}

async fn worktree(parent: &Path, original: &Path, session: &str) -> Result<Candidate> {
    let path = direct_child(parent, original)?;
    let dot_git = path.join(".git");
    let pointer = fs::symlink_metadata(&dot_git)?;
    ensure!(
        pointer.is_file() && !linked(&pointer) && pointer.len() < 4096,
        "Not a linked Git worktree"
    );
    let common = read_git(
        &path,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await?;
    let common = Path::new(common.trim());
    ensure!(
        common.file_name().is_some_and(|name| name == ".git"),
        "Unrecognised source repository"
    );
    let source = plain_dir(common.parent().context("Repository missing")?)?;
    ensure!(
        !source.starts_with(parent),
        "Source repository is inside the managed worktrees"
    );

    let top = read_git(&path, &["rev-parse", "--show-toplevel"]).await?;
    ensure!(
        dunce::canonicalize(top.trim())? == path,
        "Git working directory changed"
    );
    let branch = read_git(&path, &["symbolic-ref", "--short", "HEAD"]).await?;
    let branch = branch.trim();
    ensure!(
        branch == format!("lascoria/{session}"),
        "Not a Lascoria task branch"
    );

    let registration = read_git(&source, &["worktree", "list", "--porcelain", "-z"]).await?;
    let branch_field = format!("branch refs/heads/{branch}");
    let registered = registration.split("\0\0").any(|entry| {
        let mut fields = entry.split('\0');
        fields
            .next()
            .and_then(|field| field.strip_prefix("worktree "))
            .is_some_and(|registered| {
                dunce::canonicalize(registered).is_ok_and(|registered| registered == path)
            })
            && entry.split('\0').any(|field| field == branch_field)
            && !entry
                .split('\0')
                .any(|field| field == "locked" || field.starts_with("locked "))
    });
    ensure!(
        registered,
        "Git no longer registers this worktree, or it is locked"
    );

    let flags = read_git(&path, &["ls-files", "-v", "-z"]).await?;
    ensure!(
        flags
            .split_terminator('\0')
            .all(|entry| entry.starts_with("H ")),
        "Git is skipping files in this worktree"
    );
    let index = read_git(&path, &["ls-files", "--stage", "-z"]).await?;
    ensure!(
        !index
            .split_terminator('\0')
            .any(|entry| entry.starts_with("160000 ")),
        "Worktree contains submodules"
    );

    let status = read_git(
        &path,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=matching",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    ensure!(
        status.is_empty(),
        "The worktree contains changed, untracked or ignored files"
    );
    let head = read_git(&path, &["rev-parse", "HEAD"]).await?;
    let published = read_git(
        &source,
        &[
            "for-each-ref",
            "--count=1",
            "--format=%(refname)",
            "--contains",
            head.trim(),
            "refs/remotes/",
        ],
    )
    .await?;
    ensure!(
        !published.trim().is_empty(),
        "Commit has no local remote-tracking reference"
    );

    let kind = Kind::Worktree {
        source,
        branch: branch.to_owned(),
    };
    let fingerprint = format!("{head}{branch}");
    spawn_blocking(move || candidate(path, kind, &fingerprint)).await?
}

struct WorktreeRecord {
    path: PathBuf,
    session: String,
    archived: bool,
}

fn retained(db: &Db) -> Result<Vec<WorktreeRecord>> {
    // Archived single-folder sessions keep their transcript and can continue from
    // the source repository after their checkout is reclaimed. Removed-session
    // receipts also cover former multi-folder sessions.
    let mut stmt = db.0.prepare(
        "SELECT path, session, archived FROM (
           SELECT DISTINCT w.value ->> '$.path' AS path, w.value ->> '$.sessionId' AS session,
                           0 AS archived, p.rowid AS sequence
           FROM presentation p, json_each(p.value, '$.retainedWorktrees') w
           WHERE p.id LIKE 'data:cleanup:%' AND NOT EXISTS
             (SELECT 1 FROM sessions s WHERE s.id = w.value ->> '$.sessionId')
           UNION ALL
           SELECT json_extract(s.value,'$.managedWorkspace.path'), s.id, 1, s.rowid
           FROM sessions s WHERE json_extract(s.value,'$.lifecycle') = 'archived'
             AND COALESCE(json_type(s.value,'$.managedWorkspaces'), 'null') = 'null'
             AND COALESCE(json_extract(s.value,'$.workspaceDiscarded'),0) = 0
         ) WHERE typeof(path) = 'text' AND typeof(session) = 'text'
         ORDER BY archived DESC, sequence DESC LIMIT 96",
    )?;
    Ok(stmt
        .query_map([], |row| {
            Ok(WorktreeRecord {
                path: PathBuf::from(row.get::<_, String>(0)?),
                session: row.get(1)?,
                archived: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

fn protected_paths(db: &Db, owner: Option<&str>) -> Result<Vec<String>> {
    // Select paths directly so scanning never loads full session transcripts.
    let mut query = db.0.prepare(
        "WITH others AS (SELECT value FROM sessions WHERE id IS NOT ?1)
        SELECT json_extract(value,'$.workspace') FROM others
        UNION SELECT json_extract(value,'$.managedWorkspace.path') FROM others
        UNION SELECT json_extract(value,'$.managedWorkspace.source') FROM others
        UNION SELECT json_extract(w.value,'$.path') FROM others s, json_each(s.value,'$.managedWorkspaces') w
        UNION SELECT json_extract(w.value,'$.source') FROM others s, json_each(s.value,'$.managedWorkspaces') w
        UNION SELECT json_extract(w.value,'$.path') FROM others s, json_each(s.value,'$.projectContext.folders') w
        UNION SELECT json_extract(w.value,'$.path') FROM presentation p, json_each(p.value,'$.folders') w
          WHERE p.id LIKE 'project:%'",
    )?;
    let values = query
        .query_map([owner], |row| row.get::<_, Option<String>>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(values.into_iter().flatten().collect())
}

async fn unused(db: &Arc<Mutex<Db>>, item: &Candidate, record: &WorktreeRecord) -> Result<bool> {
    let paths = {
        let db = db.lock().unwrap();
        let owner = record.archived.then_some(record.session.as_str());
        let session = db.get("sessions", &record.session)?;
        match (record.archived, session) {
            (false, None) => {}
            (true, Some(row))
                if row["lifecycle"] == "archived"
                    && row["workspaceDiscarded"] != true
                    && row["managedWorkspaces"].is_null()
                    && row["managedWorkspace"]["path"]
                        .as_str()
                        .is_some_and(|value| Path::new(value) == record.path) => {}
            _ => return Ok(false),
        }
        protected_paths(&db, owner)?
    };
    let path = item.path.clone();
    Ok(spawn_blocking(move || !paths.iter().any(|value| references(value, &path))).await?)
}

fn references(value: &str, path: &Path) -> bool {
    let value = Path::new(value);
    value.starts_with(path) || dunce::canonicalize(value).is_ok_and(|value| value.starts_with(path))
}

fn lock_existing(path: &Path) -> Result<File> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() && !linked(&meta),
        "Storage lock is unavailable"
    );
    let lock = lascoria_runtime::platform::private_file(path, false)?;
    lock.try_lock()
        .map_err(|_| anyhow::anyhow!("Files are in use"))?;
    Ok(lock)
}

fn cache_candidates(root: &Path) -> (Vec<Candidate>, Vec<File>) {
    let mut result = Vec::new();
    let mut locks = Vec::new();
    let started = Instant::now();
    if let Ok(parent) = plain_dir(&root.join("browser-qa"))
        && let Ok(lock) = lock_existing(&parent.join("profiles.lock"))
        && let Ok(entries) = fs::read_dir(&parent)
    {
        for entry in entries.take(64).flatten() {
            if started.elapsed() >= Duration::from_secs(4) {
                break;
            }
            let name = entry.file_name();
            let known = name
                .to_str()
                .and_then(|name| name.strip_prefix("retired-"))
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok());
            if known
                && let Ok(path) = direct_child(&parent, &entry.path())
                && let Ok(item) = candidate(path, Kind::Browser, "browser")
            {
                result.push(item);
                if result.len() >= LIMIT / 2 {
                    break;
                }
            }
        }
        locks.push(lock);
    }
    if let Ok(runtime) = plain_dir(&root.join("runtime"))
        && let Ok(bundle) = direct_child(&runtime, &runtime.join(lascoria_runtime::MUSE_BUILD))
        && let Ok(lock) = lock_existing(&bundle.join("install.lock"))
        && let Ok(item) = candidate(bundle.join("muse.partial"), Kind::Muse, "muse")
    {
        result.push(item);
        locks.push(lock);
    }
    (result, locks)
}

fn local_cache(root: &Path, selected: Option<&BTreeSet<String>>) -> (Vec<Value>, Vec<Value>) {
    let mut previews = Vec::new();
    let mut removed = Vec::new();
    let (items, locks) = cache_candidates(root);
    for item in items {
        if let Some(ids) = selected {
            if ids.contains(&item.id) {
                let deletion = match item.kind {
                    Kind::Browser => fs::remove_dir_all(&item.path),
                    Kind::Muse => fs::remove_file(&item.path),
                    Kind::Worktree { .. } => unreachable!(),
                };
                if deletion.is_ok() {
                    removed.push(item.preview());
                }
            }
        } else {
            previews.push(item.preview());
        }
    }
    // Release at the end of the operation, even if a concurrently spawned
    // process briefly inherited a descriptor before exec.
    for lock in locks {
        let _ = lock.unlock();
    }
    (previews, removed)
}

pub async fn handle(
    db: Arc<Mutex<Db>>,
    root: PathBuf,
    operation: &str,
    params: &Value,
) -> Result<Value> {
    let _guard = CLEANUP
        .try_lock()
        .context("Another storage cleanup is open in this window or running")?;
    let root = spawn_blocking(move || plain_dir(&root)).await??;
    let selected = if operation == "storage/scan" {
        None
    } else {
        let ids = params["ids"].as_array().context("Choose items to clean")?;
        ensure!(
            !ids.is_empty() && ids.len() <= LIMIT,
            "Choose between 1 and {LIMIT} items"
        );
        Some(
            ids.iter()
                .map(|id| {
                    id.as_str()
                        .filter(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()))
                        .map(str::to_owned)
                        .context("Invalid cleanup selection")
                })
                .collect::<Result<BTreeSet<_>>>()?,
        )
    };
    let local_root = root.clone();
    let local_selected = selected.clone();
    let (mut preview, mut removed) =
        spawn_blocking(move || local_cache(&local_root, local_selected.as_ref())).await?;
    let mut kept = 0;
    let started = Instant::now();
    if let Ok(parent) = plain_dir(&root.join("worktrees")) {
        let paths = retained(&db.lock().unwrap())?;
        for record in paths.into_iter().filter(|record| record.path.exists()) {
            if started.elapsed() >= Duration::from_secs(22) || preview.len() >= LIMIT {
                break;
            }
            let item = worktree(&parent, &record.path, &record.session).await;
            let Ok(item) = item else {
                kept += 1;
                continue;
            };
            if let Some(ids) = &selected {
                if !ids.contains(&item.id) {
                    continue;
                }
                let Ok(_worktree_guard) = WORKTREE_REFERENCES.try_write() else {
                    continue;
                };
                if !unused(&db, &item, &record).await? {
                    continue;
                }
                let Kind::Worktree { source, .. } = &item.kind else {
                    unreachable!()
                };
                let target = item.path.to_str().context("Worktree path is not UTF-8")?;
                // Git holds its own worktree lock and checks again for tracked and untracked work.
                // The branch is deliberately retained, and removal is never forced.
                if crate::workspace::git(source, &["worktree", "remove", "--", target])
                    .await
                    .is_ok()
                {
                    if record.archived {
                        // Keep the session row, including retained transcript, evidence and
                        // source repository for a later continuation.
                        db.lock().unwrap().0.execute(
                            "UPDATE sessions SET value=json_set(value,'$.workspaceDiscarded',json('true'))
                             WHERE id=?1 AND json_extract(value,'$.lifecycle')='archived'",
                            [&record.session],
                        )?;
                    }
                    removed.push(item.preview());
                }
            } else if unused(&db, &item, &record).await? {
                preview.push(item.preview());
            } else {
                kept += 1;
            }
        }
    }
    Ok(match selected {
        None => json!({"items":preview,"keptWorktrees":kept}),
        Some(ids) => json!({"skipped":ids.len().saturating_sub(removed.len()),"removed":removed}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Result<Self> {
            let path = std::env::temp_dir().join(format!("lsc-clean-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path)?;
            Ok(Self(path))
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn interrupted_download_respects_the_installer_lock_and_revalidates_selection() -> Result<()> {
        let fixture = Fixture::new()?;
        let runtime = fixture.0.join("runtime").join(lascoria_runtime::MUSE_BUILD);
        fs::create_dir_all(&runtime)?;
        let install =
            lascoria_runtime::platform::private_file(&runtime.join("install.lock"), false)?;
        let partial = runtime.join("muse.partial");
        let installed = runtime.join(lascoria_runtime::executable("muse"));
        fs::write(&installed, b"keep the installed CLI")?;
        fs::write(&partial, b"rebuildable")?;
        install.try_lock()?;
        assert!(local_cache(&fixture.0, None).0.is_empty());
        install.unlock()?;
        drop(install);
        let (items, _) = local_cache(&fixture.0, None);
        assert_eq!(items.len(), 1);
        let old = items[0]["id"].as_str().unwrap().to_owned();
        fs::write(&partial, b"a replacement download")?;
        assert!(
            local_cache(&fixture.0, Some(&BTreeSet::from([old])))
                .1
                .is_empty()
        );
        let (items, _) = local_cache(&fixture.0, None);
        let id = items[0]["id"].as_str().unwrap().to_owned();
        let (_, removed) = local_cache(&fixture.0, Some(&BTreeSet::from([id])));
        assert_eq!(removed.len(), 1);
        assert!(!partial.exists());
        assert!(installed.exists());
        Ok(())
    }

    #[test]
    fn browser_cleanup_requires_a_retired_profile_and_an_idle_lease() -> Result<()> {
        let fixture = Fixture::new()?;
        let root = fixture.0.join("browser-qa");
        fs::create_dir(&root)?;
        let lease = lascoria_runtime::platform::private_file(&root.join("profiles.lock"), false)?;
        let live = root.join(uuid::Uuid::new_v4().to_string());
        let retired = root.join(format!("retired-{}", uuid::Uuid::new_v4()));
        let unknown = root.join("retired-unknown");
        for dir in [&live, &retired, &unknown] {
            fs::create_dir(dir)?;
            let path = dir.join("test.dat");
            fs::write(&path, b"preview")?;
            let old = SystemTime::now() - Duration::from_secs(2 * 86_400);
            let times = fs::FileTimes::new().set_modified(old);
            File::options().write(true).open(path)?.set_times(times)?;
            #[cfg(unix)]
            File::open(dir)?.set_times(times)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                // FILE_WRITE_ATTRIBUTES and FILE_FLAG_BACKUP_SEMANTICS for a directory.
                File::options()
                    .access_mode(0x100)
                    .custom_flags(0x02000000)
                    .open(dir)?
                    .set_times(times)?;
            }
        }
        lease.try_lock_shared()?;
        assert!(local_cache(&fixture.0, None).0.is_empty());
        lease.unlock()?;
        drop(lease);
        let (items, _) = local_cache(&fixture.0, None);
        assert_eq!(items.len(), 1);
        let id = items[0]["id"].as_str().unwrap().to_owned();
        assert_eq!(
            local_cache(&fixture.0, Some(&BTreeSet::from([id]))).1.len(),
            1
        );
        assert!(!retired.exists());
        assert!(live.exists() && unknown.exists());
        Ok(())
    }

    #[tokio::test]
    async fn retired_worktree_keeps_ignored_files_unpublished_commits_and_live_references()
    -> Result<()> {
        let fixture = Fixture::new()?;
        let source = fixture.0.join("source");
        let state = fixture.0.join("state");
        let parent = state.join("worktrees");
        fs::create_dir_all(&source)?;
        fs::create_dir_all(&parent)?;
        let source = plain_dir(&source)?;
        let parent = plain_dir(&parent)?;
        crate::workspace::git(&source, &["init", "-b", "main"]).await?;
        crate::workspace::git(&source, &["config", "user.name", "Cleanup fixture"]).await?;
        crate::workspace::git(&source, &["config", "user.email", "cleanup@example.test"]).await?;
        fs::write(source.join("README"), b"initial")?;
        fs::write(source.join(".gitignore"), b"scratch/\n")?;
        crate::workspace::git(&source, &["add", "."]).await?;
        crate::workspace::git(&source, &["commit", "-m", "Initial"]).await?;
        crate::workspace::git(&source, &["update-ref", "refs/remotes/origin/main", "HEAD"]).await?;
        let path = parent.join("retired");
        let managed = crate::workspace::create(&source, &path, "retired").await?;
        let db = Arc::new(Mutex::new(Db::open(&state.join("journal.sqlite"))?));
        db.lock().unwrap().put(
            "presentation",
            "data:cleanup:fixture",
            &json!({"retainedWorktrees":[{"path":path,"sessionId":"retired"}]}),
        )?;
        let scan = handle(db.clone(), state.clone(), "storage/scan", &json!({})).await?;
        let id = scan["items"][0]["id"]
            .as_str()
            .context("Expected clean worktree")?
            .to_owned();
        let selected = json!({"ids":[id]});

        db.lock().unwrap().put(
            "sessions",
            "other",
            &json!({"workspace":path,"managedWorkspace":managed}),
        )?;
        assert_eq!(
            handle(db.clone(), state.clone(), "storage/clean", &selected).await?["skipped"],
            1
        );
        db.lock().unwrap().0.execute("DELETE FROM sessions", [])?;

        crate::workspace::git(&path, &["update-index", "--assume-unchanged", "README"]).await?;
        fs::write(path.join("README"), b"hidden Git change")?;
        assert_eq!(
            handle(db.clone(), state.clone(), "storage/scan", &json!({})).await?["keptWorktrees"],
            1
        );
        fs::write(path.join("README"), b"initial")?;
        crate::workspace::git(&path, &["update-index", "--no-assume-unchanged", "README"]).await?;

        fs::create_dir(path.join("scratch"))?;
        fs::write(path.join("scratch/notes"), b"ignored, but unique")?;
        assert_eq!(
            handle(db.clone(), state.clone(), "storage/scan", &json!({})).await?["keptWorktrees"],
            1
        );
        fs::remove_dir_all(path.join("scratch"))?;
        crate::workspace::git(&path, &["commit", "--allow-empty", "-m", "Unpublished"]).await?;
        assert_eq!(
            handle(db.clone(), state.clone(), "storage/scan", &json!({})).await?["keptWorktrees"],
            1
        );
        crate::workspace::git(
            &source,
            &[
                "update-ref",
                "refs/remotes/origin/main",
                "refs/heads/lascoria/retired",
            ],
        )
        .await?;
        let scan = handle(db.clone(), state.clone(), "storage/scan", &json!({})).await?;
        let fresh = scan["items"][0]["id"]
            .as_str()
            .context("Expected published worktree")?;
        assert_ne!(fresh, id);
        db.lock().unwrap().put(
            "sessions",
            "retired",
            &json!({
                "lifecycle":"archived","workspace":path,"managedWorkspace":managed,
                "state":{"items":[{"text":"retain this transcript"}]}
            }),
        )?;
        let result = handle(db.clone(), state, "storage/clean", &json!({"ids":[fresh]})).await?;
        let archive = db.lock().unwrap().get("sessions", "retired")?.unwrap();
        assert_eq!(archive["workspaceDiscarded"], true);
        assert_eq!(
            archive["state"]["items"][0]["text"],
            "retain this transcript"
        );
        assert_eq!(result["skipped"], 0);
        assert!(!path.exists());
        assert!(
            read_git(
                &source,
                &["rev-parse", "--verify", "refs/heads/lascoria/retired"]
            )
            .await
            .is_ok()
        );
        Ok(())
    }
}
