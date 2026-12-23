use crate::workspace;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};
use uuid::Uuid;

pub const LIMIT: usize = 512 * 1024;
pub struct Snapshot {
    pub text: String,
    pub revision: String,
    permissions: fs::Permissions,
}
pub fn validate(path: &str) -> Result<()> {
    ensure!(
        !path.is_empty()
            && path.len() <= 1024
            && !path.contains(['\\', ':'])
            && !path.chars().any(char::is_control)
            && path.split('/').all(|part| !part.is_empty()
                && !part.ends_with([' ', '.'])
                && !part.eq_ignore_ascii_case(".git")
                && !part.to_ascii_lowercase().starts_with(".env")
                && !part.to_ascii_lowercase().starts_with(".lascoria-")
                && !matches!(
                    part.to_ascii_lowercase().as_str(),
                    ".npmrc" | ".netrc" | ".ssh" | ".dev"
                )),
        "Choose a project source file"
    );
    Ok(())
}
// Git names use forward slashes, even when the canonical Windows root is verbatim.
pub(super) fn joined(root: &Path, validated: &str) -> std::path::PathBuf {
    let mut path = root.to_owned();
    path.extend(validated.split('/'));
    path
}
pub async fn visible(root: &Path, path: &str) -> Result<()> {
    validate(path)?;
    let listed = workspace::git(
        root,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            path,
        ],
    )
    .await?;
    ensure!(
        listed.split('\0').any(|s| s == path),
        "Choose a Git-visible file"
    );
    Ok(())
}
pub fn read(folder: &Path, path: &str) -> Result<Snapshot> {
    read_bounded(folder, path, LIMIT)
}

pub(super) fn contained_file(folder: &Path, path: &str) -> Result<fs::File> {
    validate(path)?;
    let root = fs::canonicalize(folder)?;
    let target = joined(&root, path);
    let f = workspace::open_contained(&root, &target)?;
    ensure!(
        lascoria_runtime::platform::opened_path(&f)? == target,
        "Linked files cannot be edited"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(f.metadata()?.nlink() == 1, "Linked files cannot be edited");
    }
    #[cfg(windows)]
    ensure!(
        lascoria_runtime::platform::single_link(&f)?,
        "Linked files cannot be edited"
    );
    Ok(f)
}
pub(crate) fn read_bounded(folder: &Path, path: &str, remaining: usize) -> Result<Snapshot> {
    let limit = remaining.min(LIMIT);
    let f = contained_file(folder, path)?;
    let meta = f.metadata()?;
    ensure!(
        meta.len() <= limit as u64,
        "Choose a text file up to 512 KiB"
    );
    let mut data = Vec::new();
    f.take(limit as u64 + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() <= limit && !data.contains(&0),
        "Choose a text file up to 512 KiB"
    );
    let mut hash = Sha256::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.update(meta.dev().to_le_bytes());
        hash.update(meta.ino().to_le_bytes());
        hash.update(meta.mode().to_le_bytes());
    }
    #[cfg(windows)]
    hash.update(format!("{:?}", meta.modified()?).as_bytes());
    hash.update(&data);
    Ok(Snapshot {
        text: String::from_utf8(data).context("Choose a UTF-8 file")?,
        revision: URL_SAFE_NO_PAD.encode(hash.finalize()),
        permissions: meta.permissions(),
    })
}
pub fn save(
    folder: &Path,
    path: &str,
    text: &str,
    revision: &Value,
    authorise: impl FnOnce() -> Result<()>,
) -> Result<Value> {
    ensure!(
        text.len() <= LIMIT && !text.contains('\0'),
        "Choose a text file up to 512 KiB"
    );
    let old = read(folder, path)?;
    ensure!(
        *revision == old.revision,
        "File changed. Review both versions before saving"
    );
    ensure!(!old.permissions.readonly(), "This file is read-only");
    let root = fs::canonicalize(folder)?;
    let dest = joined(&root, path);
    let parent = dest.parent().context("Missing parent")?;
    let name = dest.file_name().context("Missing file")?;
    let dir = Dir::open_ambient_dir(&root, ambient_authority())?;
    let dir = if parent == root {
        dir
    } else {
        dir.open_dir(parent.strip_prefix(&root)?)?
    };
    let temp = format!(".lascoria-{}.tmp", Uuid::new_v4());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut f = dir.open_with(&temp, &options)?.into_std();
    let result = (|| -> Result<()> {
        ensure!(
            lascoria_runtime::platform::opened_path(&f)? == parent.join(&temp),
            "Folder changed"
        );
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        authorise()?;
        ensure!(
            read(folder, path)?.revision == old.revision
                && lascoria_runtime::platform::opened_path(&f)? == parent.join(&temp),
            "File changed during save"
        );
        f.set_permissions(old.permissions)?;
        drop(f);
        dir.rename(&temp, &dir, name)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = dir.remove_file(&temp);
    }
    result?;
    let saved = read(folder, path)?;
    ensure!(
        saved.text == text,
        "File changed after save. Review the latest version"
    );
    Ok(json!({"revision":saved.revision}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn editor_never_publishes_a_failed_or_stale_save() -> Result<()> {
        let root = std::env::temp_dir().join(format!("studio-{}", Uuid::new_v4()));
        fs::create_dir(&root)?;
        let target = root.join("input.ts");
        fs::write(&target, "one")?;
        let rev = json!(read(&root, "input.ts")?.revision);
        assert!(
            save(&root, "input.ts", "two", &rev, || anyhow::bail!(
                "permission changed"
            ))
            .is_err()
        );
        assert_eq!(fs::read_to_string(&target)?, "one");
        assert!(
            save(&root, "input.ts", "two", &rev, || {
                fs::write(&target, "other")?;
                Ok(())
            })
            .is_err()
        );
        assert_eq!(fs::read_to_string(&target)?, "other");
        assert_eq!(fs::read_dir(&root)?.count(), 1);
        let next = json!(read(&root, "input.ts")?.revision);
        save(&root, "input.ts", "final", &next, || Ok(()))?;
        assert_eq!(fs::read_to_string(&target)?, "final");
        fs::hard_link(&target, root.join("other"))?;
        assert!(read(&root, "input.ts").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&target, root.join("link"))?;
            assert!(read(&root, "link").is_err());
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }
    #[test]
    fn rejects_paths_with_ambiguous_or_sensitive_components() {
        for s in [
            "../x",
            "./x",
            "/x",
            "a//b",
            "a:b",
            "foo/.git/config",
            ".env.local",
            ".DEV/key",
            ".NPMRC",
            ".lascoria-test.tmp",
            "a\\b",
            "foo/.dev/local",
            "dir/a.",
        ] {
            assert!(validate(s).is_err(), "{s}");
        }
    }
}
