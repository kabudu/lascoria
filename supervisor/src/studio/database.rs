//! A private read-only SQLite snapshot, never a connection to the project file.
use super::files;
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, limits::Limit, types::ValueRef};
use serde_json::{Value, json};
use std::{
    path::Path,
    time::{Duration, Instant},
};

static READ: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

pub(super) async fn browse(root: &Path, p: &Value) -> Result<Value> {
    let permit = READ
        .try_acquire()
        .context("Another database is being read")?;
    let path = p["path"].as_str().context("Choose a database")?;
    ensure!(
        path.ends_with(".sqlite") || path.ends_with(".sqlite3") || path.ends_with(".db"),
        "Choose a SQLite database"
    );
    files::visible(root, path).await?;
    let root = root.to_owned();
    let path = path.to_owned();
    let table = p["table"].as_str().map(str::to_owned);
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let file = files::contained_file(&root, &path)?;
        let meta = file.metadata()?;
        let size = meta.len();
        ensure!(
            (512..=16 * 1024 * 1024).contains(&size),
            "Choose a SQLite snapshot up to 16 MiB"
        );
        for suffix in ["-wal", "-journal"] {
            ensure!(
                !files::joined(&root, &format!("{path}{suffix}")).try_exists()?,
                "Choose a closed database without pending changes"
            );
        }
        let mut db = Connection::open_in_memory()?;
        db.deserialize_read_exact("main", &file, size as usize, true)?;
        ensure!(
            meta.modified()? == file.metadata()?.modified()? && size == file.metadata()?.len(),
            "Database changed. Try again."
        );
        for suffix in ["-wal", "-journal"] {
            ensure!(
                !files::joined(&root, &format!("{path}{suffix}")).try_exists()?,
                "Database changed. Try again."
            );
        }
        inspect(&mut db, table.as_deref()).map_err(|_| {
            anyhow::anyhow!(
                "Cannot read this snapshot. Choose a supported table in a closed SQLite database."
            )
        })
    })
    .await?
}

fn inspect(db: &mut Connection, table: Option<&str>) -> Result<Value> {
    db.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    db.execute_batch("PRAGMA cell_size_check=ON; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;")?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, 1024 * 1024)?;
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 128)?;
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)?;
    let started = Instant::now();
    db.progress_handler(
        1000,
        Some(move || started.elapsed() > Duration::from_millis(300)),
    )?;
    let tables=db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' AND length(name) BETWEEN 1 AND 96 LIMIT 64")?
        .query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let Some(name) = table else {
        return Ok(json!({"tables":tables}));
    };
    ensure!(tables.iter().any(|n| n == name), "Unknown table");
    let names = db
        .prepare("SELECT name FROM pragma_table_info(?1,'main') LIMIT 12")?
        .query_map([name], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    ensure!(
        !names.is_empty() && names.iter().all(|n| n.len() <= 1024),
        "Unsupported columns"
    );
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
    let projection = names.iter().map(|n| quote(n)).collect::<Vec<_>>().join(",");
    let mut query = db.prepare(&format!(
        "SELECT {projection} FROM main.{} LIMIT 20",
        quote(name)
    ))?;
    let columns: Vec<_> = names
        .iter()
        .map(|n| n.chars().take(96).collect::<String>())
        .collect();
    let mut cursor = query.query([])?;
    let mut rows = vec![];
    while let Some(row) = cursor.next()? {
        let mut values = vec![];
        for (i, col) in names.iter().enumerate() {
            let key = col.to_ascii_lowercase();
            values.push(
                if [
                    "secret",
                    "pass",
                    "token",
                    "cookie",
                    "credential",
                    "key",
                    "auth",
                ]
                .iter()
                .any(|k| key.contains(k))
                {
                    json!("Hidden")
                } else {
                    match row.get_ref(i)? {
                        ValueRef::Null => Value::Null,
                        ValueRef::Integer(n) => json!(n.to_string()),
                        ValueRef::Real(n) => json!(n.to_string()),
                        ValueRef::Text(text) => {
                            let value = std::str::from_utf8(text).unwrap_or("Binary");
                            json!(&value[..value.floor_char_boundary(160)])
                        }
                        ValueRef::Blob(_) => json!("Binary"),
                    }
                },
            );
        }
        rows.push(values);
    }
    Ok(json!({"tables":tables,"columns":columns,"rows":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_tables_and_bounded_cells() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE example AS SELECT 1 AS n, 'abc' AS passwd, 'secret' AS access_token, zeroblob(30) AS content;CREATE VIEW hidden AS SELECT * FROM example")?;
        let page = inspect(&mut db, Some("example"))?;
        assert_eq!(page["tables"], json!(["example"]));
        assert_eq!(page["rows"][0], json!(["1", "Hidden", "Hidden", "Binary"]));
        assert!(inspect(&mut db, Some("hidden")).is_err());
        assert!(inspect(&mut db, Some("example\"; DROP TABLE example;--")).is_err());
        assert!(db.execute("DELETE FROM example", []).is_err());
        Ok(())
    }
}
