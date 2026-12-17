//! On-demand source inspection. Never cache source or put it in the command journal.
use super::*;

static READS: Semaphore = Semaphore::const_new(2);

pub(super) fn fingerprint(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(bytes))
}

pub(crate) async fn source(db: &SharedDb, params: &Value) -> Result<Value> {
    let _slot = READS
        .try_acquire()
        .context("Finish opening the other files first")?;
    let row = scope(&db.lock().unwrap(), params)?;
    let scoped = workspace::scoped(&row, params["folderId"].as_str())?;
    workspace::check_trusted_root(&scoped)?;
    let path = params["path"].as_str().context("Choose a file")?;
    ensure!(
        valid(path)
            && path
                .rsplit_once('.')
                .is_some_and(|(_, ext)| EXT.contains(&ext)),
        "Choose tracked source"
    );
    let expected = params["digest"].as_str().context("Refresh the map")?;
    let root = Path::new(scoped["workspace"].as_str().context("Workspace required")?);
    let list = git::run_with(
        root,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--cached",
            "-z",
            "--",
            path,
        ],
        Duration::from_secs(4),
        git::Options {
            read_only: true,
            local_objects: true,
            ..Default::default()
        },
    )
    .await?;
    ensure!(
        list.split(|b| *b == 0)
            .any(|entry| entry == path.as_bytes()),
        "Source is no longer tracked"
    );
    let result = workspace::files(&scoped, params).await?;
    let text = result["text"].as_str().context("Source unavailable")?;
    ensure!(
        fingerprint(text.as_bytes()) == expected,
        "Source changed. Refresh the map."
    );
    ensure!(
        scope(&db.lock().unwrap(), params)? == row,
        "Session changed. Refresh the map."
    );
    Ok(result)
}
