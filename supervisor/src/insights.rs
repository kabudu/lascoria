//! Optional local usage history. Losing an observation must never stop a turn.
//! The supervisor owns one bounded writer, independent of the recovery database.
use crate::db::Db;
use anyhow::{Result, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use std::{
    path::Path,
    sync::mpsc::{SyncSender, sync_channel},
    thread,
    time::Duration,
};

const HISTORY: i64 = 100_000;
const BATCH: usize = 64;

#[derive(Clone)]
struct Call {
    activity: String,
    label: Option<String>,
    status: Option<String>,
    effort: Option<String>,
    revision: i64,
    key: [u8; 32],
    session: String,
    project: Option<String>,
    turn: String,
    observed: i64,
    model: Option<String>,
    serving: Option<String>,
    prompt: i64,
    output: i64,
    read: Option<i64>,
    write: Option<i64>,
    reasoning: Option<i64>,
    duration: Option<i64>,
}

fn identifier(value: &str) -> Option<String> {
    (!value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b)))
    .then(|| value.to_owned())
}

fn call(db: &Db, session: &str, generation: u64, frame: &Value) -> Option<Call> {
    let session = identifier(session)?;
    let turn = identifier(frame["turn"].as_str()?)?;
    let cursor = frame["cursor"]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 1024)?;
    let count = |key: &str| {
        frame[key]
            .as_i64()
            .filter(|n| (0..=i64::from(u32::MAX)).contains(n))
    };
    let prompt = count("prompt")?;
    let output = count("output")?;
    if frame["total"].as_i64()? != prompt + output {
        return None;
    }
    let observed = frame["observed"]
        .as_i64()
        .filter(|v| (1..=253_402_300_799_999).contains(v))?;
    // Derive session ownership here, never from a worker-supplied project or path.
    let project: Option<String> = db.0.query_row(
        "SELECT json_extract(value,'$.projectContext.id') FROM sessions WHERE id=?1
         AND json_extract(value,'$.generation')=?2 AND json_extract(value,'$.lifecycle') IS NOT 'archived'",
        params![session, i64::try_from(generation).ok()?], |row| row.get(0)).optional().ok()??;
    let activity = frame["activity"].as_str().unwrap_or("model");
    if !matches!(
        activity,
        "receipt"
            | "model"
            | "task"
            | "tool"
            | "approval"
            | "delegate"
            | "retry"
            | "image"
            | "video"
    ) || (activity != "model" && prompt + output != 0)
    {
        return None;
    }
    let mut digest = Sha256::new()
        .chain_update(session.as_bytes())
        .chain_update([0]);
    if activity != "model" {
        digest.update(activity);
        digest.update([0]);
        digest.update(&turn);
        digest.update([0]);
    }
    let key = digest.chain_update(cursor.as_bytes()).finalize().into();
    Some(Call {
        activity: activity.into(),
        label: frame["label"]
            .as_str()
            .filter(|v| {
                matches!(
                    *v,
                    "bash"
                        | "read"
                        | "write"
                        | "edit"
                        | "glob"
                        | "grep"
                        | "search"
                        | "apply_patch"
                        | "web_search"
                        | "web_fetch"
                        | "shell"
                        | "ls"
                        | "task"
                        | "read_file"
                        | "write_file"
                        | "list_files"
                        | "run_command"
                        | "update_plan"
                        | "spawn_agent"
                        | "view_image"
                        | "Observe window"
                        | "Press button"
                        | "Check preview"
                        | "Browser check"
                        | "Baseline"
                        | "After change"
                        | "Project check"
                        | "Preview permission"
                        | "External tool"
                        | "Other tool"
                        | "subagent"
                        | "workflow"
                        | "Turn"
                        | "Model"
                        | "Generate"
                        | "Animate"
                        | "Continue"
                        | "Edit"
                )
            })
            .map(str::to_owned),
        status: frame["status"]
            .as_str()
            .filter(|v| {
                matches!(
                    *v,
                    "inProgress"
                        | "completed"
                        | "failed"
                        | "cancelled"
                        | "rejected"
                        | "timedOut"
                        | "approved"
                        | "approvedForSession"
                        | "approvedPolicyAmendment"
                        | "denied"
                        | "deniedPolicyAmendment"
                        | "abort"
                )
            })
            .map(str::to_owned),
        effort: frame["effort"].as_str().and_then(identifier),
        revision: count("revision").unwrap_or(0),
        key,
        session,
        project: project.as_deref().and_then(identifier),
        turn,
        observed,
        model: frame["model"].as_str().and_then(identifier),
        serving: frame["serving"].as_str().and_then(identifier),
        prompt,
        output,
        read: count("read"),
        write: count("write"),
        reasoning: count("reasoning"),
        duration: count("duration"),
    })
}

fn open(directory: &Path) -> Result<Connection> {
    // SQLite NOFOLLOW also refuses symlinked ancestors such as /var on macOS.
    // Resolve the private directory only, never the database leaf.
    let path = dunce::canonicalize(directory)?.join("insights.sqlite");
    let _file = lascoria_runtime::platform::private_file(&path, false)?;
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::from_millis(100))?;
    ensure!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? <= 2,
        "Unsupported Insights database"
    );
    // Decline an unrelated SQLite file, including a copy of the session journal.
    let app: i64 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
    ensure!(
        app == 0x4c534931
            || (app == 0
                && db.query_row("SELECT count(*) FROM sqlite_schema", [], |r| r
                    .get::<_, i64>(0))?
                    == 0),
        "Unrecognised Insights file"
    );
    db.execute_batch("PRAGMA max_page_count=32768; PRAGMA secure_delete=ON;")?;
    // Reopening an existing store must not rewrite the database header. In
    // particular, a cold cleanup should need only the deletion transaction.
    if app == 0x4c534931 && db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 2 {
        return prepare_tally(db);
    }
    db.execute_batch(
        "BEGIN;
        PRAGMA application_id=0x4c534931;
        CREATE TABLE IF NOT EXISTS calls (
          identity BLOB UNIQUE NOT NULL, session TEXT NOT NULL, project TEXT,
          turn TEXT NOT NULL, observed_ms INTEGER NOT NULL, model TEXT, serving_model TEXT,
          prompt INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER, cache_write INTEGER,
          reasoning INTEGER, duration_ms INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS by_time ON calls(observed_ms);
        ALTER TABLE calls ADD COLUMN activity TEXT NOT NULL DEFAULT 'model';
        ALTER TABLE calls ADD COLUMN label TEXT;
        ALTER TABLE calls ADD COLUMN status TEXT;
        ALTER TABLE calls ADD COLUMN effort TEXT;
        ALTER TABLE calls ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE prefs(paused INTEGER,days INTEGER, floor INTEGER,epoch INTEGER);
        INSERT INTO prefs VALUES(0,0,0,1);
        PRAGMA user_version=2; COMMIT;",
    )?;
    prepare_tally(db)
}

// The recorder is the only writer. Lazily initialise the count on the
// first insert. A single update per bulk delete preserves fast clears.
fn prepare_tally(db: Connection) -> Result<Connection> {
    db.execute_batch(
        "CREATE TEMP TABLE tally(n INTEGER);
        INSERT INTO tally VALUES(NULL);
        CREATE TEMP TRIGGER added AFTER INSERT ON main.calls BEGIN UPDATE tally SET n=n+1; END;",
    )?;
    Ok(db)
}

fn delete_rows(db: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<()> {
    let removed = db.execute(sql, params)?;
    if removed > 0 {
        db.execute("UPDATE temp.tally SET n=n-?", [i64::try_from(removed)?])?;
    }
    Ok(())
}

fn save(db: &mut Connection, calls: &[Call]) -> Result<()> {
    let tx = db.transaction()?;
    let (paused, floor) = trim(&tx)?;
    if paused {
        tx.commit()?;
        return Ok(());
    }
    {
        tx.execute(
            "UPDATE temp.tally SET n=(SELECT count(*) FROM calls) WHERE n IS NULL",
            [],
        )?;
        let mut stmt = tx.prepare_cached(
            "INSERT INTO calls VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(identity) DO UPDATE SET
            revision=excluded.revision,status=excluded.status,duration_ms=coalesce(excluded.duration_ms,calls.duration_ms)
            WHERE excluded.revision>calls.revision",
        )?;
        for c in calls.iter().filter(|c| c.observed >= floor) {
            stmt.execute(params![
                c.key,
                c.session,
                c.project,
                c.turn,
                c.observed,
                c.model,
                c.serving,
                c.prompt,
                c.output,
                c.read,
                c.write,
                c.reasoning,
                c.duration,
                c.activity,
                c.label,
                c.status,
                c.effort,
                c.revision
            ])?;
        }
    }
    enforce_limit(&tx, HISTORY)?;
    tx.commit()?;
    Ok(())
}

fn enforce_limit(db: &Connection, limit: i64) -> Result<()> {
    let count: i64 = db.query_row("SELECT n FROM temp.tally", [], |row| row.get(0))?;
    if count > limit {
        delete_rows(
            db,
            "DELETE FROM calls WHERE rowid IN (SELECT rowid FROM calls ORDER BY rowid LIMIT ?)",
            [count - limit],
        )?;
    }
    Ok(())
}

fn now() -> i64 {
    crate::db::now_ms() as i64
}
fn trim(db: &Connection) -> Result<(bool, i64)> {
    let (paused, days, floor): (bool, i64, i64) =
        db.query_row("SELECT paused,days,floor FROM prefs", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    let cutoff = if days == 0 {
        0
    } else {
        now() - days * 86_400_000
    };
    if cutoff > 0 {
        delete_rows(db, "DELETE FROM calls WHERE observed_ms<?", [cutoff])?;
    }
    Ok((paused, floor.max(cutoff)))
}

fn history(db: &mut Connection, p: &Value, lost: &AtomicU64) -> Result<Value> {
    let tx = db.transaction()?;
    match p["action"].as_str() {
        Some("clear") if p["confirmed"] == true => {
            delete_rows(&tx, "DELETE FROM calls", [])?;
            tx.execute("UPDATE prefs SET epoch=epoch+1,floor=?", [now() + 1])?;
        }
        Some("resume") => {
            tx.execute(
                "UPDATE prefs SET paused=0,epoch=epoch+1,floor=? WHERE paused=1",
                [now() + 1],
            )?;
        }
        Some("pause") => {
            tx.execute("UPDATE prefs SET paused=1,epoch=epoch+1", [])?;
        }
        Some("retention")
            if matches!(p["days"].as_i64(), Some(0 | 7 | 30 | 90 | 365))
                && p["confirmed"] == true =>
        {
            tx.execute(
                "UPDATE prefs SET days=?,epoch=epoch+1",
                [p["days"].as_i64()],
            )?;
        }
        Some("read") => {}
        _ => anyhow::bail!("Check the usage history action"),
    }
    let (paused, _) = trim(&tx)?;
    let (days, epoch, floor): (i64, i64, i64) =
        tx.query_row("SELECT days,epoch,floor FROM prefs", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    ensure!(
        p["epoch"].is_null() || p["epoch"] == epoch,
        "Usage history changed. Refresh."
    );
    let first: Option<i64> =
        tx.query_row("SELECT min(observed_ms) FROM calls", [], |r| r.get(0))?;
    let before = p["before"].as_i64().unwrap_or(i64::MAX);
    let from = p["from"].as_i64().unwrap_or(0);
    let until = p["until"].as_i64().unwrap_or(i64::MAX);
    // SQLite produces one typed JSON document per bounded page. Carry the
    // document as text across both IPC hops so neither native process needs
    // to allocate and parse a JSON tree for every counter on every call.
    // Preserve descending rowid cursors for older clients. New clients page
    // by time with rowid breaking ties. A removed cursor requires a refresh.
    let by_time = p["byTime"] == true;
    let upper = if by_time && before != i64::MAX {
        tx.query_row(
            "SELECT observed_ms FROM calls WHERE rowid=?",
            [before],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .ok_or_else(|| anyhow::anyhow!("Usage history changed. Refresh."))?
    } else {
        until
    };
    // Only one upper bound so SQLite seeks to the cursor on every page.
    let (cursor, end) = if by_time && upper >= until {
        (i64::MIN, until)
    } else {
        (before, upper)
    };
    let source = if by_time {
        "SELECT rowid AS id,* FROM calls INDEXED BY by_time
            WHERE observed_ms>=?2 AND (observed_ms,rowid)<(?3,?1)
            ORDER BY observed_ms DESC,rowid DESC LIMIT 512"
    } else {
        "SELECT rowid AS id,* FROM calls NOT INDEXED
            WHERE rowid<?1 AND observed_ms>=?2 AND observed_ms<?3
            ORDER BY rowid DESC LIMIT 512"
    };
    let mut stmt = tx.prepare_cached(&format!(
        "SELECT json_group_array(json_object(
           'at',observed_ms,'session',session,'project',project,'turn',turn,
           'kind',activity,'label',label,'status',status,'model',model,
           'serving',serving_model,'effort',effort,'prompt',prompt,'output',output,
           'read',cache_read,'write',cache_write,'reasoning',reasoning,'duration',duration_ms
         )), json_extract(json_group_array(id),'$[511]') FROM ({source})"
    ))?;
    let (records, next): (String, Option<i64>) =
        stmt.query_row(params![cursor, from, end], |r| Ok((r.get(0)?, r.get(1)?)))?;
    drop(stmt);
    tx.commit()?;
    if p["action"] == "clear" {
        lost.store(0, Ordering::Relaxed);
    }

    Ok(
        json!({"records":records,"floor":floor,"before":next,"epoch":epoch,"days":days,"paused":paused,"first":first,"lost":lost.load(Ordering::Relaxed)}),
    )
}

pub fn request(db: &crate::worker::SharedDb, p: Value) -> Result<Value> {
    let (reply, answer) = sync_channel(1);
    {
        let guard = db.lock().unwrap();
        let sender = guard.2.as_ref().and_then(|r| r.sender.as_ref());
        ensure!(
            sender.is_some_and(|s| s.try_send(Work::Query(p, reply)).is_ok()),
            "Usage history unavailable. Try again."
        );
    }
    answer.recv_timeout(Duration::from_secs(5))?
}
enum Work {
    Query(Value, SyncSender<Result<Value>>),
    Observe(Box<Call>),
    Forget(Vec<String>, SyncSender<()>, SyncSender<bool>),
}

fn forget_rows(
    connection: &mut Connection,
    sessions: &[String],
    ready: Option<&SyncSender<()>>,
) -> Result<()> {
    let tx = connection.transaction()?;
    delete_rows(
        &tx,
        "DELETE FROM calls WHERE session IN (SELECT value FROM json_each(?1))",
        [serde_json::to_string(sessions)?],
    )?;
    tx.execute("UPDATE prefs SET epoch=epoch+1", [])?;
    // A timed-out request must never perform a delayed deletion. The zero
    // capacity channel only succeeds while the archive caller is waiting.
    if let Some(ready) = ready {
        ready.send(())?;
    }
    tx.commit()?;
    Ok(())
}

pub struct Recorder {
    lost: Arc<AtomicU64>,
    sender: Option<SyncSender<Work>>,
    writer: Option<thread::JoinHandle<()>>,
}

// A rolled-back observation batch must not prevent a queued recovery action.
fn flush(db: &mut Connection, batch: &mut Vec<Call>, lost: &AtomicU64) -> Result<()> {
    let result = save(db, batch);
    if result.is_err() {
        lost.fetch_add(batch.len() as u64, Ordering::Relaxed);
    }
    batch.clear();
    result
}

impl Recorder {
    pub fn start(dir: &Path) -> Option<Self> {
        let directory = dir.to_owned();
        let (sender, receiver) = sync_channel(256);
        let lost = Arc::new(AtomicU64::new(0));
        let drops = lost.clone();
        let writer = thread::Builder::new()
            .name("insights".into())
            .spawn(move || {
                let mut connection = None;
                let mut batch = Vec::with_capacity(BATCH);
                let mut warned = false;
                loop {
                    let first = match receiver.recv_timeout(Duration::from_secs(3600)) {
                        Ok(work) => work,
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            if let Some(db) = connection.as_ref() {
                                let _ = trim(db);
                            } else if directory.join("insights.sqlite").is_file()
                                && let Ok(db) = open(&directory)
                            {
                                let _ = trim(&db);
                            }
                            continue;
                        }
                    };
                    let mut removal = None;
                    let mut query = None;
                    for work in std::iter::once(first)
                        .chain(receiver.try_iter())
                        .take(BATCH)
                    {
                        match work {
                            Work::Query(p, reply) => {
                                query = Some((p, reply));
                                break;
                            }
                            Work::Observe(row) => batch.push(*row),
                            Work::Forget(ids, ready, reply) => {
                                removal = Some((ids, ready, reply));
                                break;
                            }
                        }
                    }
                    let result = (|| -> Result<()> {
                        if query.is_none()
                            && batch.is_empty()
                            && connection.is_none()
                            && !directory.join("insights.sqlite").try_exists()?
                        {
                            if let Some((_, ready, _)) = &removal {
                                ready.send(())?;
                            }
                            return Ok(());
                        }
                        let db = match &mut connection {
                            Some(db) => db,
                            None => connection.insert(open(&directory)?),
                        };
                        if !batch.is_empty()
                            && let Err(error) = flush(db, &mut batch, &drops)
                            && (!db.is_autocommit() || (removal.is_none() && query.is_none()))
                        {
                            return Err(error);
                        }
                        if let Some((ids, ready, _)) = &removal {
                            forget_rows(db, ids, Some(ready))?;
                        }
                        if let Some((p, reply)) = query.take() {
                            let _ = reply.try_send(history(db, &p, &drops));
                        }
                        Ok(())
                    })();
                    if let Some((_, _, reply)) = removal {
                        let _ = reply.try_send(result.is_ok());
                    }
                    if let Err(error) = result {
                        if let Some((_, reply)) = query {
                            let _ = reply.try_send(Err(error));
                        }
                        drops.fetch_add(batch.len() as u64, Ordering::Relaxed);
                        connection = None;
                        if !warned {
                            eprintln!("Insights could not save some observations");
                            warned = true;
                        }
                    }
                    batch.clear();
                }
            })
            .ok()?;
        Some(Self {
            lost,
            sender: Some(sender),
            writer: Some(writer),
        })
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        drop(self.sender.take());
        if let Some(worker) = self.writer.take() {
            let _ = worker.join();
        }
    }
}

/// Keep native action receipts separate from the SDK tool that requested them.
pub fn receipt(
    db: &Db,
    session: &str,
    turn: Option<&str>,
    id: uuid::Uuid,
    label: &str,
    status: &str,
) {
    let key = id.to_string();
    record_local(
        db,
        session,
        &json!({"activity":"receipt","turn":turn.unwrap_or(&key),"observed":now(),"cursor":format!("{label}:{key}"),"prompt":0,"output":0,"total":0,"label":label,"status":status}),
    );
}

/// Only for receipts authenticated by the supervisor. SDK observations
/// always carry the worker generation that produced them.
pub fn record_local(db: &Db, session: &str, observation: &Value) {
    if db.2.is_none() {
        return;
    }
    let Ok(Some(generation)) =
        db.0.query_row(
            "SELECT json_extract(value,'$.generation') FROM sessions WHERE id=?",
            [session],
            |r| r.get::<_, u32>(0),
        )
        .optional()
    else {
        return;
    };
    record(db, session, u64::from(generation), observation);
}

pub fn record(db: &Db, session: &str, generation: u64, frame: &Value) {
    if let Some(recorder) = &db.2
        && let Some(sender) = &recorder.sender
        && let Some(row) = call(db, session, generation, frame)
        && sender.try_send(Work::Observe(Box::new(row))).is_err()
    {
        recorder.lost.fetch_add(1, Ordering::Relaxed);
    }
}

/// Called only by explicit archived-session removal. Serialize it behind pending
/// observations. Keep the journal lock across eligibility and deletion to
/// exclude concurrent reactivation. Allow one 100 ms SQLite busy
/// interval plus scheduling slack for preparation, leaving a busy archive available for retry.
pub fn forget(db: &Db, ids: &[String]) -> Result<()> {
    let Some(tx) = db.2.as_ref().and_then(|r| r.sender.as_ref()) else {
        return Ok(());
    };
    let (reply, answer) = sync_channel(1);
    let (ready, waiting) = sync_channel(0);
    ensure!(
        tx.try_send(Work::Forget(ids.to_vec(), ready, reply))
            .is_ok()
            && waiting.recv_timeout(Duration::from_millis(150)).is_ok()
            // Once commit is authorised, wait for its actual outcome. The
            // writer never acquires the journal lock and SQLite bounds busy waits.
            && answer.recv() == Ok(true),
        "Could not clear local usage history. Retry session cleanup."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rows(page: &Value) -> Value {
        serde_json::from_str(page["records"].as_str().unwrap()).unwrap()
    }

    fn journal() -> Result<Db> {
        let db = Db::open(Path::new(":memory:"))?;
        db.put(
            "sessions",
            "local",
            &json!({"generation":2,"projectContext":{"id":"example"}}),
        )?;
        Ok(db)
    }
    fn frame() -> Value {
        json!({"turn":"t1","cursor":"cursor-1","observed":1_735_689_599_999_i64,
            "prompt":100,"read":35,"output":20,"total":120,"model":"model-alias",
            "serving":"actual-version","project":"untrusted","text":"not stored"})
    }

    #[test]
    fn first_observation_survives_midnight_and_restart() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let mut db = journal()?;
        let mut event = frame();
        for stamp in [1_735_689_599_999_i64, 1_735_689_600_001] {
            db.2 = Recorder::start(&root);
            event["observed"] = json!(stamp);
            record(&db, "local", 2, &event);
            drop(db.2.take());
        }
        let path = root.join("insights.sqlite");
        let conn = open(&root)?;
        let totals: (i64, i64, i64, String) = conn.query_row(
            "SELECT count(*),sum(prompt+output),sum(cache_read),min(project)
            FROM calls WHERE observed_ms>=?1 AND observed_ms<?2",
            params![1_735_603_200_000_i64, 1_735_689_600_000_i64],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        assert_eq!(totals, (1, 120, 35, "example".to_string()));
        assert_eq!(
            conn.query_row("SELECT count(*) FROM calls", [], |r| r.get::<_, i64>(0))?,
            1
        );
        drop(conn);
        db.2 = Recorder::start(&root);
        event["cursor"] = json!("later");
        record(&db, "local", 2, &event);
        forget(&db, &["local".into()])?;
        drop(db.2.take());
        let conn = open(&root)?;
        assert_eq!(
            conn.query_row("SELECT count(*) FROM calls", [], |r| r.get::<_, i64>(0))?,
            0
        );
        drop(conn);
        std::fs::remove_file(path)?;
        std::fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn invalid_or_obsolete_observations_never_write() -> Result<()> {
        let db = journal()?;
        assert!(call(&db, "local", 1, &frame()).is_none());
        assert!(call(&db, "unknown", 2, &frame()).is_none());
        for (k, v) in [
            ("observed", json!(0)),
            ("total", json!(155)),
            ("output", json!(-1)),
            ("cursor", json!("")),
            ("turn", json!("/path")),
        ] {
            let mut event = frame();
            event[k] = v;
            assert!(call(&db, "local", 2, &event).is_none());
        }
        let mut event = frame();
        event["model"] = json!("private text");
        let row = call(&db, "local", 2, &event).unwrap();
        assert!(row.model.is_none() && row.write.is_none() && row.duration.is_none());
        db.put(
            "sessions",
            "local",
            &json!({"generation":2,"lifecycle":"archived"}),
        )?;
        assert!(call(&db, "local", 2, &event).is_none());
        Ok(())
    }

    #[test]
    fn unrelated_databases_and_links_are_preserved() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let path = root.join("insights.sqlite");
        Connection::open(&path)?.execute_batch("CREATE TABLE unrelated (name TEXT)")?;
        assert!(open(&root).is_err());
        assert_eq!(
            Connection::open(&path)?
                .query_row("SELECT count(*) FROM sqlite_schema", [], |r| r
                    .get::<_, i64>(0))?,
            1
        );
        std::fs::remove_file(&path)?;
        #[cfg(unix)]
        {
            let actual = root.join("target");
            std::fs::write(&actual, b"untouched")?;
            std::os::unix::fs::symlink(&actual, &path)?;
            assert!(open(&root).is_err());
            assert_eq!(std::fs::read(&actual)?, b"untouched");
            std::fs::remove_file(&path)?;
            std::fs::remove_file(actual)?;
        }
        std::fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn local_media_receipts_survive_host_replacement_without_accepting_stale_workers() -> Result<()>
    {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let mut db = journal()?;
        db.2 = Recorder::start(&root);
        let mut media = json!({"cursor":"image1","turn":"image1","activity":"image","observed":now(),"prompt":0,"output":0,"total":0,"revision":1,"status":"inProgress"});
        record(&db, "local", 2, &media);
        db.put("sessions", "local", &json!({"generation":3}))?;
        record(&db, "local", 2, &frame());
        media["revision"] = json!(2);
        media["status"] = json!("completed");
        record_local(&db, "local", &media);
        drop(db.2.take());
        let mut conn = open(&root)?;
        let page = history(&mut conn, &json!({"action":"read"}), &AtomicU64::default())?;
        assert_eq!(rows(&page).as_array().unwrap().len(), 1);
        assert_eq!(rows(&page)[0]["status"], "completed");
        drop(conn);
        std::fs::remove_file(root.join("insights.sqlite"))?;
        std::fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn full_queue_cannot_block_journal_updates() -> Result<()> {
        let mut db = journal()?;
        let (tx, rx) = sync_channel(1);
        db.2 = Some(Recorder {
            lost: Arc::default(),
            sender: Some(tx),
            writer: None,
        });
        record(&db, "local", 2, &frame());
        record(&db, "local", 2, &frame());
        db.put("sessions", "local", &json!({"generation":3}))?;
        assert!(forget(&db, &["local".into()]).is_err());
        assert!(rx.try_recv().is_ok() && rx.try_recv().is_err());
        Ok(())
    }

    #[test]
    fn revisions_retention_and_clear_are_fenced() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let db = journal()?;
        let mut conn = open(&root)?;
        let lost = AtomicU64::new(3);
        let mut f = frame();
        f["activity"] = json!("tool");
        f["label"] = json!("custom private");
        f["prompt"] = json!(0);
        f["output"] = json!(0);
        f["total"] = json!(0);
        for (rev, status) in [(1, "inProgress"), (3, "completed"), (2, "failed")] {
            f["revision"] = json!(rev);
            f["status"] = json!(status);
            save(&mut conn, &[call(&db, "local", 2, &f).unwrap()])?;
        }
        let read = json!({"action":"read"});
        let view = history(&mut conn, &read, &lost)?;
        assert_eq!(rows(&view).as_array().unwrap().len(), 1);
        assert_eq!(rows(&view)[0]["status"], "completed");
        assert!(rows(&view)[0]["label"].is_null());
        assert!(history(&mut conn, &json!({"action":"clear"}), &lost).is_err());
        history(&mut conn, &json!({"action":"pause"}), &lost)?;
        drop(conn);
        let mut conn = open(&root)?;
        save(&mut conn, &[call(&db, "local", 2, &frame()).unwrap()])?;
        assert_eq!(rows(&history(&mut conn, &read, &lost)?), rows(&view));
        history(&mut conn, &json!({"action":"resume"}), &lost)?;
        assert_eq!(
            history(
                &mut conn,
                &json!({"action":"retention","days":7,"confirmed":true}),
                &lost
            )?["records"],
            "[]"
        );
        f["observed"] = json!(now() + 10);
        save(&mut conn, &[call(&db, "local", 2, &f).unwrap()])?;
        assert!(!history(&mut conn, &read, &lost)?["first"].is_null());
        history(
            &mut conn,
            &json!({"action":"clear","confirmed":true}),
            &lost,
        )?;
        save(&mut conn, &[call(&db, "local", 2, &frame()).unwrap()])?;
        let cleared = history(&mut conn, &read, &lost)?;
        assert_eq!(cleared["lost"], 0);
        assert!(cleared["first"].is_null());
        drop(conn);
        std::fs::remove_file(root.join("insights.sqlite"))?;
        std::fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn capacity_survives_gaps_and_time_pages_are_stable() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let db = journal()?;
        let mut conn = open(&root)?;
        let lost = AtomicU64::default();
        let mut event = frame();
        let mut records = vec![];
        for i in 0..520 {
            event["cursor"] = json!(i.to_string());
            event["observed"] = json!(1000 + i % 2);
            records.push(call(&db, "local", 2, &event).unwrap());
        }
        save(&mut conn, &records)?;
        delete_rows(&conn, "DELETE FROM calls WHERE rowid IN (2,5)", [])?;
        enforce_limit(&conn, 518)?;
        assert_eq!(
            conn.query_row("SELECT min(rowid) FROM calls", [], |r| r.get::<_, i64>(0))?,
            1
        );
        enforce_limit(&conn, 517)?;
        let first = history(&mut conn, &json!({"action":"read","byTime":true}), &lost)?;
        let tail = history(
            &mut conn,
            &json!({"action":"read","byTime":true,"before":first["before"]}),
            &lost,
        )?;
        assert_eq!(rows(&first)[0]["at"], 1001);
        assert_eq!(rows(&tail).as_array().unwrap().len(), 5);
        assert_eq!(rows(&tail)[4]["at"], 1000);
        assert_eq!(
            rows(&history(
                &mut conn,
                &json!({"action":"read","byTime":true,"from":1001}),
                &lost
            )?)
            .as_array()
            .unwrap()
            .len(),
            259
        );
        drop(conn);
        std::fs::remove_file(root.join("insights.sqlite"))?;
        std::fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn paging_handles_equal_timestamps_removal_and_storage_failures() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root)?;
        let db = journal()?;
        let mut conn = open(&root)?;
        let lost = AtomicU64::default();
        let mut event = frame();
        let mut records = vec![];
        for i in 0..530 {
            event["cursor"] = json!(i.to_string());
            records.push(call(&db, "local", 2, &event).unwrap());
        }
        let locker = open(&root)?;
        locker.execute_batch("BEGIN EXCLUSIVE")?;
        assert!(save(&mut conn, &records).is_err());
        locker.execute_batch("ROLLBACK")?;
        drop(locker);
        conn.execute_batch("PRAGMA max_page_count=6")?;
        assert!(save(&mut conn, &records).is_err());
        assert!(flush(&mut conn, &mut records.clone(), &lost).is_err());
        assert_eq!(lost.load(Ordering::Relaxed), 530);
        assert_eq!(
            history(&mut conn, &json!({"action":"pause"}), &lost)?["paused"],
            true
        );
        conn.execute_batch("UPDATE prefs SET paused=0; PRAGMA max_page_count=32768")?;
        save(&mut conn, &records)?;
        let first = history(&mut conn, &json!({"action":"read"}), &lost)?;
        assert_eq!(rows(&first).as_array().unwrap().len(), 512);
        let next = json!({"action":"read","before":first["before"],"epoch":first["epoch"]});
        let tail = history(&mut conn, &next, &lost)?;
        assert_eq!(rows(&tail).as_array().unwrap().len(), 18);
        assert!(tail["before"].is_null());
        let (expired, receiver) = sync_channel(0);
        drop(receiver);
        assert!(forget_rows(&mut conn, &["local".into()], Some(&expired)).is_err());
        assert_eq!(
            rows(&history(&mut conn, &next, &lost)?)
                .as_array()
                .unwrap()
                .len(),
            18
        );
        forget_rows(&mut conn, &["local".into()], None)?;
        assert!(history(&mut conn, &next, &lost).is_err());
        drop(conn);
        std::fs::remove_file(root.join("insights.sqlite"))?;
        std::fs::remove_dir(root)?;
        Ok(())
    }
}
