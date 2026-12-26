//! Fixed argument vocabulary. Run the selected vendor CLI outside the project,
//! without shell interpolation, raw diagnostics or ambient API credentials.
use crate::{auth, worker::SharedDb};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, sync::Semaphore};

static SLOT: Semaphore = Semaphore::const_new(1);
fn name(p: &Value, k: &str) -> Result<String> {
    let s = p[k].as_str().unwrap_or("");
    ensure!(
        !s.is_empty()
            && s.len() <= 160
            && !s.starts_with('-')
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".:_-".contains(&b)),
        "Check the Muse item name"
    );
    Ok(s.to_owned())
}
fn source(p: &Value, remote: bool) -> Result<String> {
    let raw = p["path"].as_str().context("Enter a source")?;
    ensure!(
        raw.len() <= 2048 && !raw.chars().any(char::is_control),
        "Invalid source"
    );
    if remote && raw.starts_with("https://") {
        super::connection::url(raw)?;
    } else {
        ensure!(
            Path::new(raw).is_absolute(),
            "Choose an absolute local path"
        );
    }
    Ok(raw.to_owned())
}
// Include file contents, not just manifest names, in the confirmation.
fn package_hash(root: &Path) -> Result<Vec<u8>> {
    use std::{fs, io::Read};
    let mut pending = vec![root.to_owned()];
    let mut bytes = 0;
    let mut entries = 1;
    let mut hash = Sha256::new();
    while let Some(path) = pending.pop() {
        let meta = fs::symlink_metadata(&path).context("Plugin source unavailable")?;
        ensure!(!meta.is_symlink(), "Choose a plugin without symbolic links");
        if meta.is_dir() {
            let mut children = Vec::new();
            for entry in fs::read_dir(&path)? {
                entries += 1;
                ensure!(entries <= 2048, "Choose a smaller plugin folder");
                children.push(entry?.path());
            }
            children.sort();
            pending.extend(children);
        } else {
            ensure!(
                meta.is_file() && meta.len() <= 16 * 1024 * 1024,
                "Unsupported plugin file"
            );
            let mut data = Vec::new();
            fs::File::open(&path)?
                .take(meta.len() + 1)
                .read_to_end(&mut data)?;
            bytes += data.len();
            ensure!(
                data.len() as u64 == meta.len() && bytes <= 32 * 1024 * 1024,
                "Plugin changed or exceeds 32 MiB"
            );
            let name = path.strip_prefix(root)?.as_os_str().as_encoded_bytes();
            hash.update(name.len().to_le_bytes());
            hash.update(name);
            hash.update(data.len().to_le_bytes());
            hash.update(data);
        }
    }
    Ok(hash.finalize().to_vec())
}
async fn preview(managed: bool, path: &str) -> Result<Value> {
    let root = Path::new(path).to_owned();
    ensure!(root.is_absolute(), "A local plugin path is required");
    let digest = tokio::task::spawn_blocking(move || package_hash(&root)).await??;
    let mut value = cli(managed, &["plugins", "validate", path]).await?;
    ensure!(
        value["valid"] == true && value["plugin"]["capabilities"].is_object(),
        "Plugin validation failed"
    );
    value["contents"] = json!(digest);
    Ok(value)
}
async fn cli(managed: bool, args: &[&str]) -> Result<Value> {
    let bin = lascoria_runtime::selected_muse().context("Choose a Muse installation first")?;
    let mut cmd = lascoria_runtime::command(bin);
    cmd.args(args)
        .arg("--json")
        .current_dir(lascoria_runtime::state_dir())
        .env_remove("META_API_KEY")
        .env_remove("MUSE_AUTH_PATH")
        .env("MUSE_NO_AUTO_UPDATE", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    if managed {
        cmd.env("XDG_CONFIG_HOME", auth::config());
    }
    let mut child = cmd
        .spawn()
        .context("Cannot start the selected Muse installation")?;
    let mut pipe = child
        .stdout
        .take()
        .context("Missing Muse output")?
        .take(2_097_153);
    let mut bytes = Vec::new();
    pipe.read_to_end(&mut bytes).await?;
    ensure!(
        bytes.len() <= 2_097_152,
        "Muse catalog is larger than 2 MiB"
    );
    let status = child.wait().await?;
    ensure!(
        status.success(),
        "Muse could not complete this operation. Check the source, trust and installed version, then refresh."
    );
    serde_json::from_slice(&bytes).context("Unexpected Muse response. Refresh before retrying.")
}
fn label(v: &Value) -> String {
    v.as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect()
}
fn capabilities(v: &Value) -> Vec<String> {
    let mut out = vec![];
    for key in [
        "skills",
        "hooks",
        "mcp_servers",
        "commands",
        "reminders",
        "session_providers",
    ] {
        if let Some(items) = v[key].as_array() {
            for item in items.iter().take(32) {
                out.push(format!("{}: {}", key, label(&item["id"])))
            }
            if items.len() > 32 {
                out.push(format!("{} more {key}", items.len() - 32));
            }
        }
    }
    out
}
fn rows(v: &Value, k: &str) -> Result<Value> {
    let all = v[k].as_array().context("Catalog unavailable")?;
    let items:Vec<_>=all.iter().take(300).map(|row|{
 let r=row.get("record").unwrap_or(row);
 let source=r.get("scope").or_else(||r.get("marketplace")).unwrap_or(&Value::Null);
 json!({"id":label(r.get("id").unwrap_or(&r["name"])),"name":label(r.get("name").unwrap_or(&r["id"])),"description":label(&r["description"]),"version":label(&r["version"]),"scope":label(source),"activation":label(&r["activation"]),"enabled":r["enabled"].as_bool(),"capabilities":capabilities(&row["plugin"]["capabilities"])})
 }).collect();
    ensure!(
        serde_json::to_vec(&items)?.len() < 480000,
        "Catalog is too large to show. Filter Muse entries first."
    );
    Ok(json!({"items":items,"total":all.len()}))
}
async fn execute(db: &SharedDb, p: &Value, request: &str) -> Result<Value> {
    let managed = auth::managed(db);
    let op = p["action"].as_str().context("Choose an action")?;
    let list: &[&str] = match op {
        "plugins" => &["plugins", "list"],
        "available" => &["plugins", "list", "--available"],
        "skills" => &["skills", "list"],
        "marketplaces" => &["plugins", "marketplace", "list"],
        _ => &[],
    };
    if !list.is_empty() {
        return rows(&cli(managed, list).await?, op);
    }
    let id = name(p, "name")?;
    let path;
    let mut args = vec!["plugins"];
    let before = match op {
        "install" => {
            path = source(p, false)?;
            args.extend(["install", &path, "--scope", "user"]);
            preview(managed, &path).await?
        }
        "installAvailable" => {
            path = format!("{}@{}", id, name(p, "market")?);
            args.extend(["install", &path, "--scope", "user"]);
            let list = cli(managed, &["plugins", "list", "--available"]).await?;
            let entry = list["available"]
                .as_array()
                .and_then(|a| {
                    a.iter().find(|x| {
                        x["marketplace"] == p["market"]
                            && x["name"] == id
                            && x["status"] == "available"
                    })
                })
                .context("Refresh the marketplace and try again")?;
            ensure!(
                entry["install"]["transport"] == "local-path",
                "This source cannot be reviewed locally"
            );
            let mut view = preview(
                managed,
                entry["install"]["source"]
                    .as_str()
                    .context("Missing source")?,
            )
            .await?;
            view["marketplaceEntry"] = entry.clone();
            view
        }
        "enable" | "disable" | "remove" | "update" | "approve" | "reject" => {
            args.extend([op, &id]);
            let old = cli(managed, &["plugins", "inspect", &id]).await?;
            if op == "update" {
                let mut next = preview(
                    managed,
                    old["record"]["source"]["path"]
                        .as_str()
                        .context("Missing plugin source")?,
                )
                .await?;
                ensure!(next["plugin"]["id"] == id, "Plugin identity changed");
                next["previous"] = old;
                next
            } else {
                old
            }
        }
        "marketAdd" => {
            path = source(p, true)?;
            args.extend(["marketplace", "add", &id, &path]);
            cli(managed, &["plugins", "marketplace", "list"]).await?
        }
        "marketUpdate" | "marketRemove" => {
            args.extend([
                "marketplace",
                if op == "marketUpdate" {
                    "update"
                } else {
                    "remove"
                },
                &id,
            ]);
            cli(managed, &["plugins", "marketplace", "list"]).await?
        }
        "skillOn" | "skillOff" | "skillManual" => {
            let scope = match p["scope"].as_str() {
                Some("plugin") => "plugin",
                Some("bundled") => "built-in",
                Some("user") => "user",
                _ => bail!("Manage project skills from their own project"),
            };
            args = vec![
                "skills",
                match op {
                    "skillOn" => "enable",
                    "skillOff" => "disable",
                    _ => "user-only",
                },
                &id,
                "--scope",
                scope,
            ];
            cli(managed, &["skills", "inspect", &id, "--source", scope]).await?
        }
        _ => bail!("Unknown Muse catalog action"),
    };
    let digest = Sha256::digest(serde_json::to_vec(&(&args, &before))?)
        .iter()
        .fold(String::new(), |mut out, b| {
            use std::fmt::Write;
            let _ = write!(out, "{b:02x}");
            out
        });
    if p.get("confirm").is_none() {
        let plugin = &before["plugin"];
        let details = if before["skill"].is_object() {
            vec![label(&before["skill"]["description"])]
        } else {
            capabilities(&plugin["capabilities"])
        };
        return Ok(
            json!({"review":digest,"name":label(&plugin["id"]),"version":label(&plugin["version"]),"capabilities":details,"known":plugin["capabilities"].is_object()||before["skill"].is_object()||op.starts_with("market")}),
        );
    }
    ensure!(
        p["confirm"] == digest,
        "Configuration changed. Refresh and review the new details."
    );
    // Consume the reviewed intent before a CLI write, including on an uncertain reply.
    ensure!(
        !request.is_empty() && request.len() <= 100,
        "Missing request identity"
    );
    {
        let db = db
            .lock()
            .map_err(|_| anyhow::anyhow!("Storage unavailable"))?;
        let key = "agent-cli-recent";
        let mut recent = db.get("presentation", key)?.unwrap_or(json!([]));
        let entries = recent.as_array_mut().context("Invalid catalog history")?;
        ensure!(
            !entries.iter().any(|e| e == request),
            "Already submitted. Refresh Muse before trying again."
        );
        entries.push(json!(request));
        if entries.len() > 128 {
            entries.remove(0);
        }
        db.put("presentation", key, &recent)?;
    }
    cli(managed, &args).await?;
    Ok(json!({"applied":true}))
}
pub async fn handle(db: &SharedDb, p: &Value, id: &str) -> Result<Value> {
    let _guard = SLOT
        .try_acquire()
        .context("Muse is still checking the catalog. Try again shortly.")?;
    tokio::time::timeout(Duration::from_secs(22), execute(db, p, id))
        .await
        .context("Muse did not answer. Refresh the catalog before retrying.")?
}
