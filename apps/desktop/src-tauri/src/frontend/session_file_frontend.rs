use crate::bootstrap::Bootstrap;
use tauri::{State, ipc::CommandScope};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub(super) async fn choose_folder(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    purpose: String,
) -> Result<Option<String>, String> {
    if scope.allows().is_empty() {
        return Err("The frontend origin is not authorized.".into());
    }
    let snapshot = bootstrap.snapshot()?;
    super::authorize_frontend(&snapshot, &window, scope.allows())?;
    let title = match purpose.as_str() {
        "working-directory" => "Choose working directory",
        "session-storage" => "Choose session storage folder",
        _ => return Err("Unknown folder picker purpose.".into()),
    };
    let owner = window.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        owner
            .dialog()
            .file()
            .set_parent(&owner)
            .set_title(title)
            .blocking_pick_folder()
    })
    .await
    .map_err(|error| format!("Cannot open the folder picker: {error}"))?;
    super::reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)?;
    selected
        .map(|path| {
            path.into_path()
                .map_err(|error| format!("Cannot use the selected folder: {error}"))?
                .into_os_string()
                .into_string()
                .map_err(|_| "The selected folder path is not valid Unicode.".into())
        })
        .transpose()
}

#[tauri::command]
pub(super) async fn choose_session_file(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    purpose: String,
) -> Result<Option<String>, String> {
    let snapshot = bootstrap.snapshot()?;
    super::authorize_frontend(&snapshot, &window, scope.allows())?;
    let (title, label, extension, save) = match purpose.as_str() {
        "import" => ("Import Pi session", "Pi JSONL", "jsonl", false),
        "export-jsonl" => ("Export Pi session", "Pi JSONL", "jsonl", true),
        "export-html" => ("Export Pi session", "HTML", "html", true),
        _ => return Err("Unknown session file picker purpose.".into()),
    };
    let owner = window.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let dialog = owner
            .dialog()
            .file()
            .set_parent(&owner)
            .set_title(title)
            .add_filter(label, &[extension]);
        if save {
            dialog
                .set_file_name(format!("session.{extension}"))
                .blocking_save_file()
        } else {
            dialog.blocking_pick_file()
        }
    })
    .await
    .map_err(|error| format!("Cannot open the session file picker: {error}"))?;
    super::reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)?;
    selected
        .map(|path| {
            path.into_path()
                .map_err(|error| format!("Cannot use the selected file: {error}"))?
                .into_os_string()
                .into_string()
                .map_err(|_| "The selected file path is not valid Unicode.".into())
        })
        .transpose()
}

#[cfg(test)]
mod tests {
    use crate::startup_state::StartupState;
    use std::sync::Arc;

    #[test]
    fn pending_picker_cannot_finish_after_backend_retry() {
        let mut state = StartupState::default();
        let origins = [Arc::new("http://tauri.localhost".to_owned())];
        state.begin().unwrap();
        state.ready("http://127.0.0.1:1234".into()).unwrap();
        let previous = state.snapshot();
        let original_url = "http://tauri.localhost/index.html?backend=http://127.0.0.1:1234"
            .parse()
            .unwrap();
        assert!(
            super::super::authorize_frontend_url(
                &state.snapshot(),
                &original_url,
                &origins,
                previous.endpoint.as_deref(),
            )
            .is_ok()
        );
        state.fail("backend stopped".into());
        state.finish();
        state.begin().unwrap();
        state.ready("http://127.0.0.1:4321".into()).unwrap();
        let url = "http://tauri.localhost/index.html?backend=http://127.0.0.1:4321"
            .parse()
            .unwrap();
        assert!(
            super::super::authorize_frontend_url(&state.snapshot(), &url, &origins, None).is_ok()
        );
        assert!(
            super::super::authorize_frontend_url(
                &state.snapshot(),
                &url,
                &origins,
                previous.endpoint.as_deref(),
            )
            .is_err()
        );
    }
}
