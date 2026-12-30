use serde::Serialize;
use tauri::{AppHandle, Manager, State, ipc::CommandScope};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use super::{authorize_frontend, reauthorize_frontend};
use crate::{bootstrap::Bootstrap, startup_state::StartupSnapshot, updates::CheckResult};

fn logs_available(snapshot: &StartupSnapshot) -> bool {
    snapshot.logs_path.is_some()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DesktopRuntimeInfo {
    app_version: &'static str,
    build: &'static str,
    git_revision: Option<&'static str>,
    os: &'static str,
    arch: &'static str,
    bun_version: Option<String>,
    pi_version: Option<String>,
    package_info_error: bool,
    local_logs_available: bool,
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned window and scope command arguments."
)]
pub(super) fn desktop_info(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<DesktopRuntimeInfo, String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let package = bootstrap.runtime_info(|| {
        let resources = window
            .app_handle()
            .path()
            .resource_dir()
            .map_err(|error| error.to_string())?;
        crate::payload::package_info_from_resources(&resources).map_err(|error| error.to_string())
    })?;
    let local_logs_available = logs_available(&snapshot);
    let package_info_error = package.as_ref().is_some_and(Result::is_err);
    let package = package.and_then(Result::ok);
    Ok(DesktopRuntimeInfo {
        app_version: env!("CARGO_PKG_VERSION"),
        build: if cfg!(debug_assertions) {
            "debug"
        } else {
            "release"
        },
        git_revision: option_env!("GOLDFINCH_GIT_SHA"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        bun_version: package.as_ref().map(|info| info.bun_version.clone()),
        pi_version: package.map(|info| info.pi_version),
        package_info_error,
        local_logs_available,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_availability_follows_the_active_snapshot() {
        let mut state = crate::startup_state::StartupState::default();
        state.paths(Some("local logs".into()), None);
        assert!(logs_available(&state.snapshot()));
        state.paths(None, None);
        assert!(!logs_available(&state.snapshot()));
    }
}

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
