use std::io;

use tauri::{AppHandle, Manager};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::{bootstrap::Bootstrap, desktop_startup};

#[derive(Clone, Copy)]
pub(super) enum FailureKind {
    Startup,
    Shutdown,
}

pub(super) fn is_foreground(app: &AppHandle) -> io::Result<bool> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let hwnd = window
        .hwnd()
        .map_err(|error| io::Error::other(error.to_string()))?;
    // SAFETY: GetForegroundWindow takes no pointers and returns an opaque window handle.
    Ok(std::ptr::eq(unsafe { GetForegroundWindow() }, hwnd.0))
}

pub(super) fn show_runtime_failure(app: &AppHandle, kind: FailureKind) {
    let remote_selected = match app.try_state::<Bootstrap>() {
        Some(bootstrap) => match bootstrap.remote_endpoint() {
            Ok(endpoint) => endpoint.is_some(),
            Err(error) => {
                desktop_startup::report_failure(&error);
                return;
            }
        },
        None => false,
    };
    if (matches!(kind, FailureKind::Shutdown) || !remote_selected)
        && let Err(error) = desktop_startup::show_bootstrap(app)
    {
        desktop_startup::report_failure(&format!("Cannot show backend recovery: {error}"));
    }
    if matches!(kind, FailureKind::Shutdown) {
        desktop_startup::show_shutdown_failure(app);
    }
}
