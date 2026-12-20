//! Native choosers. Selection never reads contents or grants Muse permissions; the supervisor
//! validates every chosen path again before it reads or writes.
use std::{path::PathBuf, sync::Arc};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{Semaphore, oneshot};

pub struct FolderPicker(Arc<Semaphore>);
impl Default for FolderPicker {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(1)))
    }
}

impl FolderPicker {
    /// One native chooser at a time across the app.
    pub fn acquire(&self) -> Result<tokio::sync::OwnedSemaphorePermit, String> {
        self.0
            .clone()
            .try_acquire_owned()
            .map_err(|_| "A file chooser is already open".into())
    }
}

fn selected_path(path: PathBuf) -> Result<String, String> {
    let path = dunce::simplified(&path);
    let text = path.to_str().ok_or("Choose a folder with a UTF-8 path")?;
    if !path.is_absolute() || text.len() > 4096 || text.chars().any(char::is_control) {
        return Err("Choose an absolute folder path of at most 4096 bytes".into());
    }
    Ok(text.to_owned())
}

#[tauri::command]
pub async fn pick_workspace_folder(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
) -> Result<Option<String>, String> {
    let permit = picker
        .0
        .clone()
        .try_acquire_owned()
        .map_err(|_| "A folder chooser is already open")?;
    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Choose a workspace folder")
        .pick_folder(move |selection| {
            // Keep admission bounded even if the requesting WebView goes away.
            let _permit = permit;
            let result = selection
                .map(|file| {
                    file.into_path()
                        .map_err(|e| e.to_string())
                        .and_then(selected_path)
                })
                .transpose();
            let _ = send.send(result);
        });
    receive
        .await
        .map_err(|_| "Folder chooser closed unexpectedly")?
}

/// Save location for an exported backup. The native dialog owns overwrite confirmation.
#[tauri::command]
pub async fn pick_backup_destination(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
    suggested: String,
) -> Result<Option<String>, String> {
    let permit = picker.acquire()?;
    let name = if suggested.len() <= 200
        && !suggested.is_empty()
        && suggested
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_. ".contains(c))
    {
        suggested
    } else {
        "lascoria-backup.sqlite".into()
    };
    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Export Lascoria backup")
        .set_file_name(name)
        .add_filter("Lascoria backup", &["sqlite"])
        .save_file(move |selection| {
            let _permit = permit;
            let result = selection
                .map(|file| {
                    file.into_path()
                        .map_err(|e| e.to_string())
                        .and_then(selected_path)
                })
                .transpose();
            let _ = send.send(result);
        });
    receive
        .await
        .map_err(|_| "File chooser closed unexpectedly")?
}

#[tauri::command]
pub async fn export_project_browser_test(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
    project_id: uuid::Uuid,
    check_id: uuid::Uuid,
    version: u32,
) -> Result<bool, String> {
    let permit = picker.acquire()?;
    super::request(
        "browser/projectCheckExportPreview",
        serde_json::json!({"projectId":project_id,"checkId":check_id,"version":version}),
        uuid::Uuid::new_v4().to_string(),
    )
    .await?;

    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Save Playwright test")
        .set_file_name("lascoria-browser-check.spec.ts")
        .add_filter("Playwright test (.spec.ts)", &["ts"])
        .save_file(move |selection| {
            let _permit = permit;
            let result = selection
                .map(|file| {
                    file.into_path()
                        .map_err(|error| error.to_string())
                        .and_then(selected_path)
                })
                .transpose();
            let _ = send.send(result);
        });
    let Some(path) = receive
        .await
        .map_err(|_| "File chooser closed unexpectedly")??
    else {
        return Ok(false);
    };
    super::request(
        "browser/projectCheckExport",
        serde_json::json!({"projectId":project_id,"checkId":check_id,"version":version,"path":path}),
        uuid::Uuid::new_v4().to_string(),
    ).await?;
    Ok(true)
}

/// Markdown destination for a transcript export. Only a path leaves the chooser; the
/// supervisor refuses private-state, linked and non-.md destinations.
#[tauri::command]
pub async fn pick_transcript_destination(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
    suggested: String,
) -> Result<Option<String>, String> {
    let permit = picker
        .0
        .clone()
        .try_acquire_owned()
        .map_err(|_| "A file chooser is already open")?;
    let name = if suggested.len() <= 200
        && suggested.ends_with(".md")
        && suggested
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_. ".contains(c))
    {
        suggested
    } else {
        "lascoria-transcript.md".into()
    };
    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Export transcript")
        .set_file_name(name)
        .add_filter("Markdown", &["md"])
        .save_file(move |selection| {
            let _permit = permit;
            let result = selection
                .map(|file| {
                    file.into_path()
                        .map_err(|e| e.to_string())
                        .and_then(selected_path)
                })
                .transpose();
            let _ = send.send(result);
        });
    receive
        .await
        .map_err(|_| "File chooser closed unexpectedly")?
}

/// Destination for a support report the user has already previewed.
#[tauri::command]
pub async fn pick_support_report_destination(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
) -> Result<Option<String>, String> {
    let permit = picker
        .0
        .clone()
        .try_acquire_owned()
        .map_err(|_| "A file chooser is already open")?;
    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Save support report")
        .set_file_name("lascoria-support-report.json")
        .add_filter("JSON", &["json"])
        .save_file(move |selection| {
            let _permit = permit;
            let result = selection
                .map(|file| {
                    file.into_path()
                        .map_err(|e| e.to_string())
                        .and_then(selected_path)
                })
                .transpose();
            let _ = send.send(result);
        });
    receive
        .await
        .map_err(|_| "File chooser closed unexpectedly")?
}

/// Backup file to import. Only a path leaves the chooser; the supervisor validates the file.
#[tauri::command]
pub async fn pick_backup_file(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
) -> Result<Option<String>, String> {
    pick_file(
        &window,
        &picker,
        "Import Lascoria backup",
        "Lascoria backup",
        &["sqlite"],
    )
    .await
}

pub async fn pick_file(
    window: &tauri::WebviewWindow,
    picker: &FolderPicker,
    title: &str,
    filter: &str,
    extensions: &[&str],
) -> Result<Option<String>, String> {
    let permit = picker.acquire()?;
    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(window)
        .set_title(title)
        .add_filter(filter, extensions)
        .pick_file(move |selection| {
            let _permit = permit;
            let result = selection
                .map(|file| {
                    file.into_path()
                        .map_err(|e| e.to_string())
                        .and_then(selected_path)
                })
                .transpose();
            let _ = send.send(result);
        });
    receive
        .await
        .map_err(|_| "File chooser closed unexpectedly")?
}

/// Only write a new, explicitly chosen local document.
#[tauri::command]
pub async fn export_usage(
    window: tauri::WebviewWindow,
    picker: tauri::State<'_, FolderPicker>,
    format: String,
    contents: String,
) -> Result<bool, String> {
    use std::io::Write;
    if !matches!(format.as_str(), "csv" | "json") || contents.len() > 128 * 1024 * 1024 {
        return Err("Choose a smaller date range.".into());
    }
    let permit = picker.acquire()?;
    let (send, receive) = oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Save usage insights")
        .set_file_name(format!("lascoria-usage.{format}"))
        .add_filter("Usage insights", &[format.as_str()])
        .save_file(move |selection| {
            let _permit = permit;
            let _ = send.send(selection);
        });
    let Some(file) = receive
        .await
        .map_err(|_| "File chooser closed unexpectedly")?
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|_| "Choose a local file.")?;
    if path.extension().and_then(|x| x.to_str()) != Some(format.as_str()) {
        return Err(format!("Choose a .{format} file."));
    }
    tokio::task::spawn_blocking(move || {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&path)
            .map_err(|_| "Choose a new file name in a writable folder.")?;
        file.write_all(contents.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(|_| "Export incomplete. Check free space.")?;
        Ok(true)
    })
    .await
    .map_err(|_| "Export interrupted.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_bounded_absolute_text_paths_leave_the_picker() {
        let root = std::env::temp_dir().join("folder with spaces");
        assert_eq!(selected_path(root.clone()).unwrap(), root.to_str().unwrap());
        assert!(selected_path(PathBuf::from("relative")).is_err());
        assert!(selected_path(root.join("line\nbreak")).is_err());
        assert!(selected_path(root.join("x".repeat(4097))).is_err());
        // No existence/readability probe here: Rust validates at explicit Save/Start.
        assert!(selected_path(root.join("not-created")).is_ok());
    }
}
