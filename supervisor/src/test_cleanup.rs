//! Only for private, disposable fixture directories. Never replay Git operations.
use std::{io, path::Path, time::Duration};

async fn retry_sharing_violation(
    windows: bool,
    mut remove: impl FnMut() -> io::Result<()>,
) -> io::Result<()> {
    for ms in [25, 50, 100, 200, 400] {
        match remove() {
            Err(e) if windows && e.raw_os_error() == Some(32) => {
                tokio::time::sleep(Duration::from_millis(ms)).await;
            }
            result => return result,
        }
    }
    remove()
}

pub async fn finish(root: &Path, test: anyhow::Result<()>) -> anyhow::Result<()> {
    use anyhow::Context;
    let cleanup = retry_sharing_violation(cfg!(windows), || std::fs::remove_dir_all(root)).await;
    if let Err(e) = cleanup {
        return match test {
            Err(failure) => Err(failure.context(format!("Fixture cleanup also failed: {e}"))),
            Ok(()) => Err(e).context("Removing disposable Git fixture"),
        };
    }
    test
}

#[tokio::test]
async fn retries_only_windows_sharing_violations() {
    for (windows, code, expected) in [(false, 32, 1), (true, 5, 1), (true, 32, 6)] {
        let mut calls = 0;
        let result = retry_sharing_violation(windows, || {
            calls += 1;
            Err(io::Error::from_raw_os_error(code))
        })
        .await;
        assert_eq!(result.unwrap_err().raw_os_error(), Some(code));
        assert_eq!(calls, expected);
    }
    let mut locked = true;
    retry_sharing_violation(true, || {
        if std::mem::take(&mut locked) {
            Err(io::Error::from_raw_os_error(32))
        } else {
            Ok(())
        }
    })
    .await
    .unwrap();
}
