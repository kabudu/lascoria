//! User-selected local evidence. Image bytes stay out of prompts, status and the command journal.
use crate::{SharedDb, attachments, db::Db, workspace};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{io::Read, path::Path};

const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TOTAL: i64 = 24 * 1024 * 1024;
const MAX_PER_RUN: u32 = 3;

struct Scope<'a> {
    session: &'a str,
    turn: &'a str,
    artifact: &'a str,
}

impl<'a> Scope<'a> {
    fn new(value: &'a Value) -> Result<Self> {
        Ok(Self {
            session: value["sessionId"].as_str().context("Session required")?,
            turn: value["turnId"].as_str().context("Browser check required")?,
            artifact: value["artifactId"].as_str().context("Snapshot required")?,
        })
    }
    fn check(&self, db: &Db) -> Result<()> {
        let row = db
            .get("sessions", self.session)?
            .context("Session unavailable")?;
        ensure!(
            row["browserChecks"]
                .as_array()
                .is_some_and(|checks| checks.iter().any(|check| {
                    check["turnId"] == self.turn && check["artifactId"] == self.artifact
                })),
            "Select the browser check and its original snapshot"
        );
        Ok(())
    }
}

pub fn handle(
    db: &SharedDb,
    operation: &str,
    payload: &Value,
    request_id: &Value,
) -> Result<Value> {
    let scope = Scope::new(payload)?;
    if operation == "browser/screenshotAdd" {
        let id = request_id.as_str().context("Request ID required")?;
        uuid::Uuid::parse_str(id).context("Invalid screenshot ID")?;
        scope.check(&db.lock().unwrap())?;
        let path = Path::new(
            payload["path"]
                .as_str()
                .context("Choose a screenshot file")?,
        );
        let parent = path
            .parent()
            .filter(|_| path.is_absolute())
            .context("Choose a local screenshot file")?;
        // Windows handle paths and std::fs::canonicalize both retain the extended path prefix.
        let file = workspace::open_contained(&std::fs::canonicalize(parent)?, path)?;
        let mut bytes = Vec::new();
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
        ensure!(
            (bytes.len() as u64) <= MAX_BYTES,
            "Choose a screenshot under 2 MiB"
        );
        let (media, width, height) = attachments::sniff(&bytes)?;
        ensure!(
            matches!(media, "image/png" | "image/jpeg")
                && u64::from(width) * u64::from(height) <= 9_000_000,
            "Choose a PNG or JPEG screenshot up to 9 megapixels"
        );
        let db = db.lock().unwrap();
        scope.check(&db)?;
        if let Some(matches) = db.0.query_row(
            "SELECT session=?2 AND turn=?3 AND artifact=?4 AND image=?5 FROM browser_screenshots WHERE id=?1",
            params![id, scope.session, scope.turn, scope.artifact, bytes],
            |row| row.get::<_, bool>(0),
        ).optional()? {
            ensure!(matches, "This screenshot ID was already used for different evidence");
            return Ok(json!({"id":id}));
        }
        let (count, total): (u32, i64) = db.0.query_row(
            "SELECT count(*) FILTER (WHERE session=?1 AND turn=?2), COALESCE(sum(length(image)),0) FROM browser_screenshots",
            params![scope.session, scope.turn], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        ensure!(
            count < MAX_PER_RUN && total.saturating_add(i64::try_from(bytes.len())?) <= MAX_TOTAL,
            "Screenshot storage is full. Remove earlier evidence or choose a smaller screenshot"
        );
        db.0.execute(
            "INSERT INTO browser_screenshots VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                id,
                scope.session,
                scope.turn,
                scope.artifact,
                media,
                i64::try_from(crate::db::now_ms())?,
                bytes
            ],
        )?;
        return Ok(json!({"id":id}));
    }
    let db = db.lock().unwrap();
    scope.check(&db)?;
    let values = params![scope.session, scope.turn, scope.artifact];
    if operation == "browser/screenshotList" {
        let mut query = db.0.prepare(
            "SELECT id, created FROM browser_screenshots
             WHERE session=?1 AND turn=?2 AND artifact=?3 ORDER BY created,id LIMIT 3",
        )?;
        let images = query
            .query_map(values, |row| {
                Ok(json!({
                    "id":row.get::<_, String>(0)?, "createdAtMillis":row.get::<_, i64>(1)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        return Ok(json!({"images":images}));
    }
    let id = payload["screenshotId"]
        .as_str()
        .context("Screenshot required")?;
    let values = params![scope.session, scope.turn, scope.artifact, id];
    match operation {
        "browser/screenshotRead" => {
            let (media, bytes): (String, Vec<u8>) =
                db.0.query_row(
                    "SELECT media,image FROM browser_screenshots
                 WHERE session=?1 AND turn=?2 AND artifact=?3 AND id=?4 AND length(image)<=?5",
                    params![
                        scope.session,
                        scope.turn,
                        scope.artifact,
                        id,
                        i64::try_from(MAX_BYTES)?
                    ],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?
                .context("Screenshot is no longer available")?;
            Ok(json!({"mediaType":media,"base64":STANDARD.encode(bytes)}))
        }
        "browser/screenshotRemove" => {
            db.0.execute(
                "DELETE FROM browser_screenshots WHERE session=?1 AND turn=?2 AND artifact=?3 AND id=?4",
                values,
            )?;
            Ok(json!({"removed":true}))
        }
        _ => bail!("Unsupported screenshot operation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn screenshots_are_bounded_scoped_and_removable() -> Result<()> {
        let db = Arc::new(Mutex::new(Db::open(Path::new(":memory:"))?));
        db.lock().unwrap().put(
            "sessions",
            "s",
            &json!({"browserChecks":[{"turnId":"check","artifactId":"snapshot"}]}),
        )?;
        let root = std::env::temp_dir().join(format!("lascoria-shot-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root)?;
        let result = (|| -> Result<()> {
            let path = root.join("synthetic.png");
            let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x01\x00\x00\x00\x01";
            std::fs::write(&path, png)?;
            let mut input =
                json!({"sessionId":"s","turnId":"check","artifactId":"snapshot","path":path});
            let mut first = Value::Null;
            for index in 0..MAX_PER_RUN {
                let id = json!(uuid::Uuid::new_v4().to_string());
                if index == 0 {
                    first = id.clone();
                }
                assert_eq!(
                    handle(&db, "browser/screenshotAdd", &input, &id)?,
                    json!({"id":id})
                );
                assert_eq!(
                    handle(&db, "browser/screenshotAdd", &input, &id)?,
                    json!({"id":id})
                );
            }
            assert!(
                handle(
                    &db,
                    "browser/screenshotAdd",
                    &input,
                    &json!(uuid::Uuid::new_v4().to_string())
                )
                .is_err()
            );
            input["screenshotId"] = first;
            assert_eq!(
                handle(&db, "browser/screenshotRead", &input, &Value::Null)?["base64"],
                STANDARD.encode(png)
            );
            let mut wrong = input.clone();
            wrong["artifactId"] = json!("unrelated");
            assert!(handle(&db, "browser/screenshotRead", &wrong, &Value::Null).is_err());
            for _ in 0..2 {
                handle(&db, "browser/screenshotRemove", &input, &Value::Null)?;
            }
            assert!(handle(&db, "browser/screenshotRead", &input, &Value::Null).is_err());
            assert_eq!(
                handle(&db, "browser/screenshotList", &input, &Value::Null)?["images"]
                    .as_array()
                    .unwrap()
                    .len(),
                2
            );
            Ok(())
        })();
        std::fs::remove_dir_all(&root)?;
        result
    }
}
