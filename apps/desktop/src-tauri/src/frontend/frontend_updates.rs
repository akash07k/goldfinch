use tauri::{AppHandle, State, ipc::CommandScope};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use super::{authorize_frontend, reauthorize_frontend};
use crate::{bootstrap::Bootstrap, updates::CheckResult};

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned window and scope command arguments."
)]
pub(super) fn desktop_version(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<&'static str, String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    Ok(env!("CARGO_PKG_VERSION"))
}

#[tauri::command]
pub(super) async fn check_updates(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    include_prerelease: Option<bool>,
) -> Result<CheckResult, String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let updates = bootstrap.updates();
    let result = tauri::async_runtime::spawn_blocking(move || updates.check(include_prerelease))
        .await
        .map_err(|error| format!("Update check worker failed: {error}"))??;
    reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)?;
    Ok(result)
}

#[tauri::command]
pub(super) async fn download_update(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<(), String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let updates = bootstrap.updates();
    tauri::async_runtime::spawn_blocking(move || updates.download())
        .await
        .map_err(|error| format!("Update download worker failed: {error}"))??;
    reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned window and scope command arguments."
)]
pub(super) fn install_update(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
    // SAFETY: GetForegroundWindow takes no arguments; its handle is only compared.
    if window.label() != "main" || !std::ptr::eq(unsafe { GetForegroundWindow() }, hwnd) {
        return Err("Update installation is available only in the foreground main window.".into());
    }
    crate::bootstrap::request_update_install(&app, &bootstrap)
}
