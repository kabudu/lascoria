//! Copy a reviewed asset with create-only publication, never replace a file.
use super::{files, scope, writable};
use crate::{creative, worker::SharedDb, workspace};
use anyhow::{Context, Result, ensure};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde_json::{Value, json};
use std::{io::Write, path::Path};

pub async fn insert(db: &SharedDb, p: &Value) -> Result<Value> {
    let _hold = crate::storage_cleanup::workspace_reference()?;
    let row = scope(db, p)?;
    workspace::check_trusted_root(&row)?;
    writable(db, &row, p)?;
    let dest = p["destination"].as_str().context("Choose a destination")?;
    files::validate(dest)?;
    let (folder, name) = dest
        .rsplit_once('/')
        .context("Choose an existing asset directory")?;
    let source = p["path"].as_str().context("Choose an approved file")?;
    let (kind, original) = source.split_once('/').context("Invalid asset path")?;
    ensure!(
        creative::valid(kind, name)
            && original.rsplit_once('.').map(|t| t.1) == name.rsplit_once('.').map(|t| t.1)
            && folder.split('/').all(|s| !s.starts_with('.')
                && !matches!(
                    s.to_ascii_lowercase().as_str(),
                    "target" | "node_modules" | "dist"
                )),
        "Keep the approved format and choose a project asset directory"
    );
    let mut check = p.clone();
    check["action"] = json!("use");
    let approved = creative::handle(db, &check).await?;
    let db = db.clone();
    let p = p.clone();
    let folder = folder.to_owned();
    let name = name.to_owned();
    tokio::task::spawn_blocking(move || {
        let root = std::fs::canonicalize(row["workspace"].as_str().context("Folder missing")?)?;
        let (asset, bytes) = creative::inspect(&root, &p)?;
        ensure!(asset == approved, "The approved file has changed");
        let directory =
            Dir::open_ambient_dir(&root, ambient_authority())?.open_dir(Path::new(&folder))?;
        let temp = format!(".lascoria-{}.tmp", uuid::Uuid::new_v4());
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.mode(0o666);
        }
        let mut out = directory.open_with(&temp, &options)?.into_std();
        let result = (|| -> Result<Value> {
            let expected = files::joined(&root, &folder).join(&temp);
            ensure!(
                lascoria_runtime::platform::opened_path(&out)? == expected,
                "Choose an unlinked directory"
            );
            out.write_all(&bytes)?;
            out.sync_all()?;
            writable(&db, &row, &p)?;
            let guard = db
                .lock()
                .map_err(|_| anyhow::anyhow!("Session unavailable"))?;
            let key = creative::scope_key("creative", &p)?;
            let current = guard
                .get("presentation", &key)?
                .context("Review this file again")?;
            ensure!(
                p["revision"].is_u64()
                    && current["revision"] == p["revision"]
                    && lascoria_runtime::platform::opened_path(&out)? == expected,
                "The choice or destination changed"
            );
            directory
                .hard_link(&temp, &directory, &name)
                .context("Choose an unused destination on a filesystem supporting links")?;
            Ok(json!({"destination":p["destination"],"digest":asset["digest"]}))
        })();
        drop(out);
        let _ = directory.remove_file(&temp);
        result
    })
    .await?
}
