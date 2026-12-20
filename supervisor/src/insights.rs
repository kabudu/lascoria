//! Optional local model-call history. Losing an observation must never stop a turn.
//! The supervisor owns one bounded writer, independent of the recovery database.
use crate::db::Db;
use anyhow::{Result, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::mpsc::{SyncSender, sync_channel},
    thread,
    time::Duration,
};

const HISTORY: i64 = 100_000;
const BATCH: usize = 64;

struct Call {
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
    let key = Sha256::new()
        .chain_update(session.as_bytes())
        .chain_update([0])
        .chain_update(cursor.as_bytes())
        .finalize()
        .into();
    Some(Call {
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
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? <= 1,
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
    db.execute_batch("PRAGMA max_page_count=32768;")?;
    // Reopening an existing store must not rewrite the database header. In
    // particular, a cold cleanup should need only the deletion transaction.
    if app == 0x4c534931 {
        return Ok(db);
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
        PRAGMA user_version=1; COMMIT;",
    )?;
    Ok(db)
}

fn save(db: &mut Connection, calls: &[Call]) -> Result<()> {
    let tx = db.transaction()?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO calls VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(identity) DO NOTHING",
        )?;
        for c in calls {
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
                c.duration
            ])?;
        }
    }
    // Rowids are append-only here. Never scan the table to count it on every write.
    tx.execute(
        "DELETE FROM calls WHERE rowid <= (SELECT max(rowid) FROM calls) - ?1",
        [HISTORY],
    )?;
    tx.commit()?;
    Ok(())
}

enum Work {
    Observe(Box<Call>),
    Forget(Vec<String>, SyncSender<bool>),
}

fn forget_rows(connection: &mut Connection, sessions: &[String]) -> Result<()> {
    connection.execute(
        "DELETE FROM calls WHERE session IN (SELECT value FROM json_each(?1))",
        [serde_json::to_string(sessions)?],
    )?;
    Ok(())
}

pub struct Recorder {
    sender: Option<SyncSender<Work>>,
    writer: Option<thread::JoinHandle<()>>,
}

impl Recorder {
    pub fn start(dir: &Path) -> Option<Self> {
        let directory = dir.to_owned();
        let (sender, receiver) = sync_channel(256);
        let writer = thread::Builder::new()
            .name("insights".into())
            .spawn(move || {
                let mut connection = None;
                let mut batch = Vec::with_capacity(BATCH);
                let mut warned = false;
                while let Ok(first) = receiver.recv() {
                    let mut removal = None;
                    for work in std::iter::once(first)
                        .chain(receiver.try_iter())
                        .take(BATCH)
                    {
                        match work {
                            Work::Observe(row) => batch.push(*row),
                            Work::Forget(ids, reply) => {
                                removal = Some((ids, reply));
                                break;
                            }
                        }
                    }
                    if let Some((ids, _)) = &removal {
                        batch.retain(|row| !ids.contains(&row.session));
                    }
                    let result = (|| -> Result<()> {
                        if batch.is_empty()
                            && connection.is_none()
                            && !directory.join("insights.sqlite").try_exists()?
                        {
                            return Ok(());
                        }
                        let db = match &mut connection {
                            Some(db) => db,
                            None => connection.insert(open(&directory)?),
                        };
                        if !batch.is_empty() {
                            save(db, &batch)?;
                        }
                        if let Some((ids, _)) = &removal {
                            forget_rows(db, ids)?;
                        }
                        Ok(())
                    })();
                    if let Some((_, reply)) = removal {
                        let _ = reply.try_send(result.is_ok());
                    }
                    if result.is_err() {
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

pub fn record(db: &Db, session: &str, generation: u64, frame: &Value) {
    if let Some(sender) = db.2.as_ref().and_then(|r| r.sender.as_ref())
        && let Some(row) = call(db, session, generation, frame)
    {
        let _ = sender.try_send(Work::Observe(Box::new(row)));
    }
}

/// Called only by explicit archived-session removal. Serialize it behind pending
/// observations. If the writer is busy, leave the archived session selectable for retry.
pub fn forget(db: &Db, ids: &[String]) -> Result<()> {
    let Some(tx) = db.2.as_ref().and_then(|r| r.sender.as_ref()) else {
        return Ok(());
    };
    let (reply, answer) = sync_channel(1);
    ensure!(
        tx.try_send(Work::Forget(ids.to_vec(), reply)).is_ok()
            && answer.recv_timeout(Duration::from_secs(2)) == Ok(true),
        "Could not clear local usage history. Retry session cleanup."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
    fn full_queue_cannot_block_journal_updates() -> Result<()> {
        let mut db = journal()?;
        let (tx, rx) = sync_channel(1);
        db.2 = Some(Recorder {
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
}
