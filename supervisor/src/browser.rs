// Browser targets are normalised as loopback URLs. This validates the requested
// preview. Muse still owns the browser and enforces its own approval policy.
use crate::{SharedDb, review};
use anyhow::{Context, Result, ensure};
use reqwest::Url;
use serde_json::Value;
use std::path::Path;

pub(crate) fn preview(value: &str) -> Result<Url> {
    ensure!(
        value.len() <= 1024 && !value.chars().any(char::is_control),
        "Preview address is too long or contains control characters"
    );
    let url = Url::parse(value).context("Enter a valid local preview address")?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            && url.port_or_known_default().is_some_and(|port| port != 0)
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none(),
        "Use a localhost preview address without credentials or query parameters"
    );
    Ok(url)
}

pub async fn prompt(db: &SharedDb, row: &Value, check: &Value) -> Result<String> {
    ensure!(
        if check["linkedTabId"].is_string() {
            row["state"]["relayToolsAvailable"] == true
        } else {
            row["state"]["browserSetupSupported"] == true
        },
        "This Muse host does not offer the selected browser mode"
    );
    let target = preview(check["url"].as_str().context("Preview address required")?)?;
    let criteria = check["criteria"].as_str().unwrap_or("");
    ensure!(
        !criteria.trim().is_empty() && criteria.len() <= 2000,
        "Describe what to verify in up to 2,000 bytes"
    );
    let steps = if check["steps"].is_null() {
        Vec::new()
    } else {
        let list = check["steps"]
            .as_array()
            .context("Browser steps must be a list")?;
        ensure!(list.len() <= 12, "Use up to 12 browser steps");
        list.iter()
            .map(|step| {
                let text = step.as_str().context("Browser steps must be text")?.trim();
                ensure!(
                    !text.is_empty() && text.len() <= 320 && !text.chars().any(char::is_control),
                    "Each browser step must be one line of up to 320 bytes"
                );
                Ok(text)
            })
            .collect::<Result<Vec<_>>>()?
    };
    let artifact_id = check["artifactId"]
        .as_str()
        .context("Capture a revision first")?;
    let artifact = db
        .lock()
        .unwrap()
        .get("artifacts", artifact_id)?
        .context("Unknown captured revision")?;
    ensure!(
        row["id"] == artifact["sessionId"]
            && artifact["taskId"] == check["sourceTurnId"]
            && check["folderId"] == artifact["folder"]["id"],
        "Captured revision belongs to another task"
    );
    ensure!(
        row["state"]["turns"].as_array().is_some_and(|turns| {
            turns.iter().any(|turn| {
                turn["turnId"] == check["sourceTurnId"] && turn["terminal"] == "completed"
            })
        }),
        "Select a completed implementation task"
    );
    let workspace = Path::new(row["workspace"].as_str().context("Workspace unavailable")?);
    if let Some(folder) = artifact["folder"]["id"].as_str() {
        let scoped = crate::workspace::scoped(row, Some(folder))?;
        ensure!(
            scoped["workspace"] == artifact["folder"]["path"],
            "Project folder changed"
        );
    }
    let current = review::capture(review::artifact_root(&artifact, workspace)).await?;
    ensure!(
        current["fingerprint"] == artifact["fingerprint"],
        "Workspace changed since capture. Capture a fresh revision"
    );
    let revision = artifact["fingerprint"]
        .as_str()
        .context("Missing revision fingerprint")?;
    let journey = if steps.is_empty() {
        String::new()
    } else {
        let numbered = steps
            .iter()
            .enumerate()
            .map(|(index, text)| format!("{}. {text}", index + 1))
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "\n\nFollow these browser steps in order. If a control or expected state is missing, report where the check stopped.\n{numbered}"
        )
    };
    if check["linkedTabId"].is_string() {
        crate::linked_browser::arm(row["id"].as_str().context("Session required")?, check)?;
        return Ok(format!(
            "Verify the local preview at {target}. Call the Lascoria MCP tool check_shared_preview once. The user approves the configured button click in the Browser card. Report the tool's observed outcome, even if it cannot complete. Do not use another browser, shell or file tool and do not retry the click. The observation is associated with repository snapshot {revision}. It does not identify the server's deployed build."
        ));
    }
    Ok(format!(
        "Browser verification of the local preview at {target}\n\n\
         Use Muse Computer Use to verify the expected behaviour with test data. \
         Stay on the preview origin. Stop if it redirects outside that origin or asks for sign-in, \
         secrets, or actions outside the test environment. Do not modify files. \
         If browser access is unavailable or you cannot verify the served build, say so. \
         Report the observed result, reproduction steps and any limitation, including whether the preview \
         could be confirmed to match repository snapshot {revision}.{journey}\n\nExpected behaviour:\n{criteria}"
    ))
}

#[cfg(test)]
mod tests {
    use super::preview;

    #[test]
    fn accepts_local_preview_and_refuses_external_or_credentialed_targets() {
        for url in [
            "http://localhost:3000/cart",
            "https://127.0.0.1/app",
            "http://[::1]:8080/",
        ] {
            assert!(preview(url).is_ok(), "{url}");
        }
        for url in [
            "https://localhost.example/app",
            "http://127.0.0.1@example.com/",
            "http://me:secret@localhost/",
            "http://localhost/?token=secret",
            "http://localhost:0/",
            "file:///tmp/index.html",
            "http://local\nhost/",
        ] {
            assert!(preview(url).is_err(), "{url}");
        }
    }

    #[tokio::test]
    async fn verification_refuses_a_snapshot_from_another_task_or_changed_tree()
    -> anyhow::Result<()> {
        use crate::{db::Db, review::capture, workspace::git};
        use serde_json::json;
        use std::{
            fs,
            sync::{Arc, Mutex},
        };
        let root = std::env::temp_dir().join(format!("lascoria-browser-{}", uuid::Uuid::new_v4()));
        let repo = root.join("repo");
        fs::create_dir_all(&repo)?;
        git(&repo, &["init", "-q"]).await?;
        fs::write(repo.join("app.txt"), "before")?;
        git(&repo, &["add", "app.txt"]).await?;
        git(
            &repo,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-qm",
                "Initial",
            ],
        )
        .await?;
        let repo = dunce::canonicalize(repo)?;
        let mut artifact = capture(&repo).await?;
        artifact["sessionId"] = json!("s");
        artifact["taskId"] = json!("implementation");
        let db = Arc::new(Mutex::new(Db::open(&root.join("journal.sqlite"))?));
        db.lock().unwrap().put("artifacts", "capture", &artifact)?;
        let row = json!({"id":"s","workspace":repo,"state":{"browserSetupSupported":true,"turns":[{"turnId":"implementation","terminal":"completed"}]}});
        let mut check = json!({"url":"http://localhost:3000/cart","criteria":"Checkout opens","artifactId":"capture","sourceTurnId":"other"});
        assert!(
            super::prompt(&db, &row, &check)
                .await
                .unwrap_err()
                .to_string()
                .contains("another task")
        );
        check["sourceTurnId"] = json!("implementation");
        check["steps"] = json!(["Open the cart", "Choose Checkout"]);
        let prompt = super::prompt(&db, &row, &check).await?;
        assert!(prompt.contains(artifact["fingerprint"].as_str().unwrap()));
        assert!(prompt.contains("1. Open the cart\n2. Choose Checkout"));
        let mut malformed = check.clone();
        malformed["steps"] = json!(["Press Enter\nRead payment details"]);
        assert!(super::prompt(&db, &row, &malformed).await.is_err());
        fs::write(repo.join("app.txt"), "after")?;
        assert!(
            super::prompt(&db, &row, &check)
                .await
                .unwrap_err()
                .to_string()
                .contains("changed since capture")
        );
        drop(db);
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
