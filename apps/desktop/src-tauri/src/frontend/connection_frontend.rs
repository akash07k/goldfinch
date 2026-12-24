use std::{
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use tauri::{AppHandle, Manager, State, ipc::CommandScope};

use crate::{
    bootstrap::Bootstrap, connection::Connection, desktop_runtime::DesktopRuntime,
    startup_state::StartupPhase,
};

use super::{authorize_frontend, reauthorize_frontend};

#[tauri::command]
pub(super) async fn prepare_local_backend(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<(), String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let runtime: Arc<DesktopRuntime> = bootstrap.prepare_local(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let state = runtime.snapshot().map_err(|error| error.to_string())?;
            match state.phase {
                StartupPhase::Ready => return Ok(()),
                StartupPhase::Error | StartupPhase::ShutdownError | StartupPhase::Stopped => {
                    return Err(state
                        .message
                        .unwrap_or_else(|| "The Local backend could not start.".into()));
                }
                StartupPhase::Stopping => {
                    return Err("The Local backend is shutting down.".into());
                }
                StartupPhase::Starting if Instant::now() >= deadline => {
                    return Err(
                        "The Local backend is still starting. Try again when it is ready.".into(),
                    );
                }
                StartupPhase::Starting => thread::sleep(Duration::from_millis(50)),
            }
        }
    })
    .await
    .map_err(|error| format!("Cannot wait for the Local backend: {error}"))??;
    reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned app, state, window, and scope command arguments."
)]
pub(super) fn select_connection(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: Connection,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    if let Some(sign_in) = app.get_webview_window(super::proxy_sign_in::LABEL) {
        sign_in
            .close()
            .map_err(|error| format!("Cannot close the sign-in window: {error}"))?;
    }
    let previous = bootstrap.select_connection(connection)?;
    if let Err(error) = crate::desktop_startup::show_bootstrap(&app) {
        return match bootstrap.restore_connection(previous) {
            Ok(()) => Err(format!("Cannot open the selected backend: {error}")),
            Err(restore) => Err(format!(
                "Cannot open the selected backend: {error}; cannot restore the previous connection: {restore}"
            )),
        };
    }
    Ok(())
}
