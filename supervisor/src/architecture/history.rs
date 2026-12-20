//! Only immutable Git objects from this workspace's recent first-parent history.
//! Never check out, run filters, follow symlinks or accept a client revision expression.
use super::*;
use crate::db::Db;
const DEADLINE: Duration = Duration::from_secs(4);
const MIB: usize = 1024 * 1024;

fn oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}
async fn local(root: &Path, args: &[&str]) -> Result<Vec<u8>> {
    git::run_with(
        root,
        args,
        DEADLINE,
        git::Options {
            read_only: true,
            local_objects: true,
            ..Default::default()
        },
    )
    .await
}

pub(super) async fn commits(root: &Path) -> Result<Vec<Value>> {
    let bytes = local(
        root,
        &[
            "log",
            "--no-show-signature",
            "--first-parent",
            "-20",
            "--format=%H%x00%ct%x00%an%x00%s",
            "HEAD",
            "--",
        ],
    )
    .await;
    let bytes = match bytes {
        Ok(data) => data,
        Err(error) => {
            // A fresh Git repository can still have staged files. Do not
            // silently turn a failed history read on a valid HEAD into an empty history.
            if local(root, &["symbolic-ref", "--quiet", "HEAD"])
                .await
                .is_ok()
                && local(root, &["rev-parse", "--revs-only", "HEAD"])
                    .await?
                    .is_empty()
            {
                return Ok(Vec::new());
            }
            return Err(error);
        }
    };
    let mut commits = Vec::new();
    for line in String::from_utf8_lossy(&bytes).lines() {
        let parts: Vec<_> = line.splitn(4, '\0').collect();
        ensure!(parts.len() == 4 && oid(parts[0]), "Invalid Git history");
        let label = |s: &str| {
            s.chars()
                .filter(|c| !c.is_control())
                .take(100)
                .collect::<String>()
        };
        commits.push(json!({"id":parts[0],"at":parts[1].parse::<i64>()?,"author":label(parts[2]),"title":label(parts[3])}));
    }
    ensure!(!commits.is_empty(), "No commits");
    Ok(commits)
}

type Sources = BTreeMap<String, Vec<u8>>;
pub(super) struct Tree {
    pub names: Vec<u8>,
    pub changed: Vec<u8>,
    pub files: Sources,
    pub fingerprint: Option<String>,
    pub partial: bool,
}

struct Blob<'a> {
    path: &'a str,
    hash: &'a str,
    size: usize,
    mode: u32,
}

fn decode(
    mut data: &[u8],
    blobs: &[Blob<'_>],
    complete: bool,
) -> Result<(Sources, Option<String>)> {
    let mut files = BTreeMap::new();
    let mut digest = Sha256::new();
    digest.update(b"lascoria-files-v1");
    for b in blobs {
        let header = format!("{} blob {}\n", b.hash, b.size);
        data = data
            .strip_prefix(header.as_bytes())
            .context("Git object mismatch")?;
        ensure!(data.get(b.size) == Some(&b'\n'), "Incomplete Git object");
        let bytes = &data[..b.size];
        if complete {
            digest.update((b.path.len() as u64).to_be_bytes());
            digest.update(b.path.as_bytes());
            digest.update(b.mode.to_be_bytes());
            digest.update((b.size as u64).to_be_bytes());
            digest.update(bytes);
        }
        if valid(b.path)
            && b.path
                .rsplit_once('.')
                .is_some_and(|(_, ext)| EXT.contains(&ext))
        {
            files.insert(b.path.to_owned(), bytes[..b.size.min(65537)].to_vec());
        }
        data = &data[b.size + 1..];
    }
    ensure!(data.is_empty(), "Unexpected Git object data");
    let fingerprint = complete.then(|| {
        format!(
            "sha256:{}",
            digest
                .finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        )
    });
    Ok((files, fingerprint))
}

pub(super) async fn tree(root: &Path, commit: &str, checks: bool) -> Result<Tree> {
    ensure!(oid(commit), "Invalid commit");
    let listing = local(root, &["ls-tree", "-rlz", commit, "--"]).await?;
    let changed = local(
        root,
        &[
            "diff-tree",
            "--first-parent",
            "--diff-merges=first-parent",
            "--root",
            "-r",
            "--name-only",
            "--no-commit-id",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "-z",
            commit,
            "--",
        ],
    )
    .await?;
    let mut names = Vec::new();
    let mut blobs = Vec::new();
    let mut total = 0;
    let mut complete = checks;
    let mut partial = false;
    for line in listing.split(|b| *b == 0).filter(|l| !l.is_empty()) {
        let Ok(record) = std::str::from_utf8(line) else {
            complete = false;
            partial = true;
            continue;
        };
        let (meta, path) = record.split_once('\t').context("Invalid tree entry")?;
        let fields: Vec<_> = meta.split_whitespace().collect();
        ensure!(fields.len() == 4 && oid(fields[2]), "Invalid tree metadata");
        names.extend_from_slice(path.as_bytes());
        names.push(0);
        if !matches!(fields[0], "100644" | "100755") || fields[1] != "blob" {
            complete = false;
            partial = true;
            continue;
        }
        let size = fields[3].parse::<usize>()?;
        let source = valid(path)
            && path
                .rsplit_once('.')
                .is_some_and(|(_, ext)| EXT.contains(&ext));
        if !complete && !source {
            continue;
        }
        if size > MIB || total + size > 16 * MIB || blobs.len() >= 2200 {
            complete = false;
            partial |= source;
            continue;
        }
        total += size;
        let mode = if cfg!(unix) && fields[0] == "100755" {
            0o111
        } else {
            0
        };
        blobs.push(Blob {
            path,
            hash: fields[2],
            size,
            mode,
        });
    }
    blobs.sort_unstable_by_key(|b| b.path);
    let mut input = Vec::new();
    for b in &blobs {
        input.extend_from_slice(b.hash.as_bytes());
        input.push(b'\n');
    }
    let data = git::run_with_limit(
        root,
        &["cat-file", "--batch"],
        DEADLINE,
        git::Options {
            input: Some(&input),
            read_only: true,
            local_objects: true,
            ..Default::default()
        },
        17 * MIB,
    )
    .await?;
    let (files, fingerprint) = decode(&data, &blobs, complete)?;
    Ok(Tree {
        names,
        changed,
        files,
        fingerprint,
        partial,
    })
}

// A matching receipt proves which session recorded the commit. It does not
// establish authorship by a particular turn, or attribute commits made outside Lascoria.
pub(super) fn committed_here(
    db: &Db,
    id: &str,
    folder: Option<&str>,
    commit: &str,
) -> Result<bool> {
    Ok(db.0.query_row(
        "SELECT EXISTS(SELECT 1 FROM (SELECT value FROM commands ORDER BY rowid DESC LIMIT 512)
         WHERE json_extract(value,'$.operation')='workspace/commit'
         AND json_extract(value,'$.status')='applied'
         AND json_extract(value,'$.sessionId')=?1
         AND json_extract(value,'$.params.folderId') IS ?2
         AND json_extract(value,'$.result.head')=?3)",
        rusqlite::params![id, folder, commit],
        |row| row.get(0),
    )?)
}

// Only projected metadata, never terminal output or shell text.
pub(super) fn checks(db: &Db, id: &str, folder: Option<&str>) -> Result<Vec<Value>> {
    let mut query=db.0.prepare("SELECT json_object('id',id,'status',json_extract(value,'$.status'),
 'outcome',json_extract(value,'$.result.outcome'),'stable',json_extract(value,'$.result.contentUnchanged'),
 'files',json_extract(value,'$.result.endFilesFingerprint'),'time',json_extract(value,'$.result.completedAtMillis'))
 FROM (SELECT id,value FROM commands ORDER BY rowid DESC LIMIT 512)
 WHERE json_extract(value,'$.sessionId')=?1 AND json_extract(value,'$.operation')='workspace/run'
 AND json_extract(value,'$.params.folderId') IS ?2 ORDER BY json_extract(value,'$.createdAtMillis') DESC LIMIT 32")?;
    let rows = query.query_map(rusqlite::params![id, folder], |r| r.get::<_, String>(0))?;
    rows.map(|s| Ok(serde_json::from_str(&s?)?)).collect()
}
pub(super) fn validation(checks: &[Value], files: Option<&str>, historical: bool) -> Value {
    let matching = |r: &&Value| {
        files.is_some_and(|f| r["files"] == f) && r["stable"] == 1 && r["status"] == "applied"
    };
    let run = if historical {
        checks.iter().find(matching)
    } else {
        checks.first()
    };
    let Some(run) = run else {
        return json!({"state":if !checks.is_empty()&&files.is_none(){"unverified"}else{"missing"}});
    };
    let state = if run["status"] == "running" {
        "running"
    } else if run["status"] != "applied"
        || !matches!(run["outcome"].as_str(), Some("passed" | "failed"))
    {
        "incomplete"
    } else if files.is_none() || run["stable"] != 1 || !run["files"].is_string() {
        "unverified"
    } else if !matching(&run) {
        "stale"
    } else if run["outcome"] == "passed" {
        "passed"
    } else {
        "failed"
    };
    json!({"state":state,"time":run["time"],"id":run["id"]})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn check_states_never_promote_unstable_results() {
        let run = json!({"id":"r","files":"A","stable":1,"status":"applied","outcome":"passed"});
        let observed = |r: Value| validation(&[r], Some("A"), false)["state"].clone();
        assert_eq!(observed(run.clone()), "passed");
        for (field, value, expected) in [
            ("status", json!("running"), "running"),
            ("outcome", json!("timedOut"), "incomplete"),
            ("files", json!("B"), "stale"),
            ("stable", json!(0), "unverified"),
            ("outcome", json!("failed"), "failed"),
        ] {
            let mut changed = run.clone();
            changed[field] = value;
            assert_eq!(observed(changed), expected);
        }
        assert_eq!(
            validation(std::slice::from_ref(&run), None, false)["state"],
            "unverified"
        );
        assert_eq!(
            validation(&[run], Some("different"), true)["state"],
            "missing"
        );
    }

    #[tokio::test]
    async fn immutable_history_and_exact_checks() -> Result<()> {
        let path =
            dunce::canonicalize(std::env::temp_dir())?.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&path)?;
        let result = fixture(&path).await;
        crate::test_cleanup::finish(&path, result).await
    }
    async fn fixture(root: &Path) -> Result<()> {
        use crate::workspace::git;
        git(root, &["init", "-q"]).await?;
        git(root, &["config", "user.name", "Fixture"]).await?;
        git(root, &["config", "user.email", "fixture@example.invalid"]).await?;
        std::fs::write(root.join("a.ts"), "import './b';\n")?;
        std::fs::write(root.join("b.ts"), "export const b=1;\n")?;
        git(root, &["add", "."]).await?;
        let db = std::sync::Arc::new(Mutex::new(Db::open(Path::new(":memory:"))?));
        db.lock().unwrap().put(
            "sessions",
            "s",
            &json!({"id":"s","workspace":root,"lifecycle":"connected"}),
        )?;
        let staged = read(&db, &json!({"sessionId":"s"})).await?;
        assert_eq!(staged["history"], json!([]));
        assert_eq!(staged["nodes"][0]["changed"], true);
        git(root, &["commit", "-qm", "Module"]).await?;
        let identity = workspace::files_fingerprint(root).await?;
        let old = git(root, &["rev-parse", "HEAD"]).await?;
        std::fs::write(root.join("a.ts"), "export const x=2;\n")?;
        git(root, &["commit", "-qam", "Remove import"]).await?;
        let before = git(root, &["rev-parse", "HEAD"]).await?;
        std::fs::write(root.join("a.ts"), "// unsaved")?;
        db.lock().unwrap().put("commands","test",&json!({"operation":"workspace/run","sessionId":"s","status":"applied","result":{"contentUnchanged":true,"endFilesFingerprint":identity,"outcome":"passed","stdout":"private output"}}))?;
        let receipt = json!({"sessionId":"s","operation":"workspace/commit","status":"applied","result":{"head":old.trim(),"output":"private output"}});
        {
            let guard = db.lock().unwrap();
            guard.put("commands", "record", &receipt)?;
            assert!(!committed_here(&guard, "s", Some("other"), old.trim())?);
            assert!(!committed_here(&guard, "other", None, old.trim())?);
            assert!(!committed_here(&guard, "s", None, before.trim())?);
        }
        let previous = read(&db, &json!({"sessionId":"s","commit":old.trim()})).await?;
        assert_eq!(previous["committedHere"], true);
        assert_eq!(previous["history"][1]["title"], "Module");
        assert_eq!(previous["nodes"][0]["links"][0]["path"], "b.ts");
        assert_eq!(previous["validation"]["state"], "passed");
        assert!(!previous.to_string().contains("private output"));
        let now = read(&db, &json!({"sessionId":"s"})).await?;
        assert_eq!(now["validation"]["state"], "stale");
        assert_eq!(now["nodes"][0]["links"], json!([]));
        assert!(
            read(&db, &json!({"sessionId":"s","commit":"HEAD~1"}))
                .await
                .is_err()
        );
        assert_eq!(git(root, &["rev-parse", "HEAD"]).await?, before);
        assert_eq!(std::fs::read_to_string(root.join("a.ts"))?, "// unsaved");
        Ok(())
    }
}
