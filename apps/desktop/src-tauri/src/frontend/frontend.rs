use tauri::{
    AppHandle, Manager, State,
    ipc::{CapabilityBuilder, CommandScope},
    plugin::{Builder, TauriPlugin},
};
use tauri_plugin_dialog::DialogExt;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_6;
use windows_core::Interface;
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::{
    bootstrap::{Bootstrap, open_path},
    desktop_startup,
    recycle::{self, RecycleOutcome, RecycleReport},
    startup_state::{StartupPhase, StartupSnapshot},
};

#[path = "connection_frontend.rs"]
mod connection_frontend;
#[path = "feedback_frontend.rs"]
mod feedback_frontend;
#[path = "feedback_frontend_sequence.rs"]
mod feedback_frontend_sequence;
#[path = "frontend_diagnostics.rs"]
mod frontend_diagnostics;
#[path = "frontend_updates.rs"]
mod frontend_updates;
#[path = "provider_browser.rs"]
mod provider_browser;
#[path = "proxy_sign_in.rs"]
mod proxy_sign_in;
#[path = "session_file_frontend.rs"]
mod session_file_frontend;

/// Creates the desktop frontend command plugin.
pub fn plugin() -> TauriPlugin<tauri::Wry> {
    Builder::new("desktop")
        .invoke_handler(tauri::generate_handler![
            action,
            connection_frontend::prepare_local_backend,
            connection_frontend::select_connection,
            frontend_updates::desktop_version,
            frontend_updates::check_updates,
            frontend_updates::download_update,
            frontend_updates::install_update,
            open_browser_task_manager,
            provider_browser::open_provider_url,
            proxy_sign_in::open_proxy_sign_in,
            session_file_frontend::choose_folder,
            session_file_frontend::choose_session_file,
            choose_attachments,
            clipboard_files,
            quit_draft_reply,
            begin_deletion_decision,
            end_deletion_decision,
            recycle_session,
            feedback_frontend::feedback_connect,
            feedback_frontend::feedback_connection_active,
            feedback_frontend::feedback_disconnect,
            feedback_frontend::feedback_claim,
            feedback_frontend::feedback_acknowledge,
            feedback_frontend::feedback_remember_ordered,
            feedback_frontend::feedback_latest,
            feedback_frontend::feedback_repeat_reply,
            feedback_frontend_sequence::feedback_share_sequence,
            feedback_frontend::feedback_provider_presented,
            feedback_frontend::feedback_typing
        ])
        .build()
}

pub(crate) fn reset_feedback_sequence() {
    feedback_frontend_sequence::reset();
}

/// Adds desktop command capabilities for the specified origin.
///
/// # Errors
///
/// Returns an error if Tauri cannot register the capability.
pub fn allow_origin(app: &AppHandle, origin: &str) -> tauri::Result<()> {
    app.add_capability(capability(origin))
}

fn capability(origin: &str) -> CapabilityBuilder {
    let capability = CapabilityBuilder::new(format!("desktop-{origin}")).window("main");
    let capability = if origin == "http://tauri.localhost" {
        capability.local(true)
    } else {
        capability.remote(format!("{origin}/*")).local(false)
    };
    capability
        .permission_scoped(
            "desktop:allow-action",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-prepare-local-backend",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-select-connection",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-desktop-version",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-check-updates",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-download-update",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-install-update",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-open-browser-task-manager",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-open-provider-url",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-open-proxy-sign-in",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-choose-folder",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-choose-session-file",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-choose-attachments",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-clipboard-files",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-quit-draft-reply",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-begin-deletion-decision",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-end-deletion-decision",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-recycle-session",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-connect",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-connection-active",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-disconnect",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-claim",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-acknowledge",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-remember-ordered",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-share-sequence",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-latest",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-repeat-reply",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-provider-presented",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-typing",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
}

#[tauri::command]
async fn clipboard_files(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    names: Vec<String>,
) -> Result<Vec<crate::clipboard::ClipboardFile>, String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let paths = tauri::async_runtime::spawn_blocking(move || crate::clipboard::files(&names))
        .await
        .map_err(|error| format!("Clipboard worker failed: {error}"))??;
    reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)?;
    Ok(paths)
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
fn begin_deletion_decision(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    decision_id: String,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    if bootstrap.remote_endpoint()?.is_some() {
        return Err("Remote sessions cannot use the local Recycle Bin.".into());
    }
    bootstrap
        .begin_deletion_decision(decision_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
fn end_deletion_decision(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    decision_id: &str,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    bootstrap
        .end_deletion_decision(decision_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "The parameters form the frontend IPC contract"
)]
async fn recycle_session(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    cwd: String,
    session_file: String,
    session_id: String,
    token: Option<String>,
    decision_id: Option<String>,
) -> Result<RecycleReport, String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    if bootstrap.remote_endpoint()?.is_some() {
        return Err("Remote sessions cannot use the local Recycle Bin.".into());
    }
    let guard = match decision_id {
        Some(id) => bootstrap.deletion_decision_operation(&id),
        None => bootstrap.begin_deletion(),
    }
    .map_err(|error| error.to_string())?;
    let runtime = bootstrap.deletion_runtime();
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    desktop_startup::show_main(&app)
        .map_err(|error| format!("Cannot show the deletion warning: {error}"))?;
    authorize_document(&window, scope.allows())?;
    let owner = window
        .hwnd()
        .map_err(|error| error.to_string())?
        .0
        .addr()
        .cast_signed();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let prepared = token.is_some();
        let reservation = runtime
            .begin_session_deletion(cwd, session_file.clone(), session_id, token)
            .map_err(|error| error.to_string())?;
        let result = recycle::recycle(std::path::Path::new(&session_file), owner);
        let deleted = prepared
            && matches!(
                &result,
                Ok(RecycleReport {
                    outcome: RecycleOutcome::Recycled | RecycleOutcome::PermanentlyDeleted,
                    ..
                })
            );
        let release = runtime
            .finish_session_deletion(reservation, deleted)
            .map_err(|error| error.to_string());
        finish_recycling(result, release)
    })
    .await
    .map_err(|error| format!("Session deletion worker failed: {error}"))?
}

fn finish_recycling(
    result: Result<RecycleReport, String>,
    release: Result<(), String>,
) -> Result<RecycleReport, String> {
    match (result, release) {
        (result, Ok(())) => result,
        (Ok(mut report), Err(error)) => {
            report.cleanup_error =
                Some(format!("Deletion ownership could not be released: {error}"));
            Ok(report)
        }
        (Err(result), Err(error)) => Err(format!(
            "{result}; cannot release deletion ownership: {error}"
        )),
    }
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
fn quit_draft_reply(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    request_id: &str,
    error: Option<String>,
    attachments: Option<Vec<crate::draft_quit::AttachmentDraft>>,
    local_drafts: Option<u32>,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    bootstrap.draft_quit_reply(
        request_id,
        error,
        attachments.unwrap_or_default(),
        local_drafts,
    )
}

#[expect(
    clippy::rc_buffer,
    reason = "Tauri command scopes supply Arc<String> values."
)]
fn authorize(snapshot: &StartupSnapshot, origins: &[std::sync::Arc<String>]) -> Result<(), String> {
    if snapshot.phase == StartupPhase::Ready
        && snapshot.endpoint.as_ref().is_some_and(|endpoint| {
            origins.iter().any(|origin| {
                origin.as_str() == endpoint || origin.as_str() == "http://tauri.localhost"
            })
        })
    {
        Ok(())
    } else {
        Err("The frontend is no longer connected to the active backend.".into())
    }
}

#[expect(
    clippy::rc_buffer,
    reason = "Tauri command scopes supply Arc<String> values."
)]
fn authorize_document(
    window: &tauri::WebviewWindow,
    origins: &[std::sync::Arc<String>],
) -> Result<(), String> {
    let url = window.url().map_err(|error| error.to_string())?;
    authorize_url(&url, origins)
}

#[expect(
    clippy::rc_buffer,
    reason = "Tauri command scopes supply Arc<String> values."
)]
fn authorize_frontend(
    snapshot: &StartupSnapshot,
    window: &tauri::WebviewWindow,
    origins: &[std::sync::Arc<String>],
) -> Result<(), String> {
    let url = window.url().map_err(|error| error.to_string())?;
    authorize_frontend_url(snapshot, &url, origins, None)
}

#[expect(
    clippy::rc_buffer,
    reason = "Tauri command scopes supply Arc<String> values."
)]
fn reauthorize_frontend(
    snapshot: &StartupSnapshot,
    window: &tauri::WebviewWindow,
    origins: &[std::sync::Arc<String>],
    original: &StartupSnapshot,
) -> Result<(), String> {
    let url = window.url().map_err(|error| error.to_string())?;
    authorize_frontend_url(snapshot, &url, origins, original.endpoint.as_deref())
}

#[expect(
    clippy::rc_buffer,
    reason = "Tauri command scopes supply Arc<String> values."
)]
fn authorize_frontend_url(
    snapshot: &StartupSnapshot,
    url: &tauri::Url,
    origins: &[std::sync::Arc<String>],
    original_endpoint: Option<&str>,
) -> Result<(), String> {
    authorize(snapshot, origins)?;
    authorize_url(url, origins)?;
    if original_endpoint.is_some_and(|endpoint| snapshot.endpoint.as_deref() != Some(endpoint)) {
        return Err("The frontend is no longer connected to the active backend.".into());
    }
    if url.origin().ascii_serialization() == "http://tauri.localhost" {
        let mut endpoints = url.query_pairs().filter(|(key, _)| key == "backend");
        if endpoints.next().map(|(_, value)| value.into_owned()) != snapshot.endpoint
            || endpoints.next().is_some()
        {
            return Err("The frontend is no longer connected to the active backend.".into());
        }
    }
    Ok(())
}

#[expect(
    clippy::rc_buffer,
    reason = "Tauri command scopes supply Arc<String> values."
)]
fn authorize_url(url: &tauri::Url, origins: &[std::sync::Arc<String>]) -> Result<(), String> {
    let origin = url.origin().ascii_serialization();
    if origins.iter().any(|allowed| allowed.as_str() == origin)
        && (origin != "http://tauri.localhost" || url.path() == "/index.html")
    {
        Ok(())
    } else {
        Err("The frontend document is no longer active.".into())
    }
}

#[tauri::command]
async fn choose_attachments(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<Option<Vec<crate::attachment_file::AttachmentFile>>, String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let owner = window.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let selected = owner
            .dialog()
            .file()
            .set_parent(&owner)
            .set_title("Choose attachments")
            .blocking_pick_files();
        selected
            .map(|paths| {
                paths
                    .into_iter()
                    .map(|path| {
                        let path = path
                            .into_path()
                            .map_err(|error| format!("Cannot use a selected file: {error}"))?
                            .into_os_string()
                            .into_string()
                            .map_err(|_| "A selected file path is not valid Unicode.".to_owned())?;
                        Ok(crate::attachment_file::describe(path))
                    })
                    .collect::<Result<Vec<_>, String>>()
            })
            .transpose()
    })
    .await
    .map_err(|error| format!("Cannot open the attachment picker: {error}"))??;
    reauthorize_frontend(&bootstrap.snapshot()?, &window, scope.allows(), &snapshot)?;
    Ok(selected)
}

#[tauri::command]
async fn open_browser_task_manager(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
    // SAFETY: GetForegroundWindow takes no arguments; its handle is only compared.
    if window.label() != "main" || !std::ptr::eq(unsafe { GetForegroundWindow() }, hwnd) {
        return Err("Browser task manager is available only in the foreground main window.".into());
    }
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |webview| {
            // SAFETY: Tauri provides a live controller on the WebView event-loop thread.
            let result = unsafe { webview.controller().CoreWebView2() }
                .and_then(|view| view.cast::<ICoreWebView2_6>())
                .and_then(|view| {
                    // SAFETY: The cast verified the interface, and it remains on the WebView thread.
                    unsafe { view.OpenTaskManagerWindow() }
                })
                .map_err(|error| format!("Cannot open browser task manager: {error}"));
            if let Err(error) = sender.try_send(result) {
                log::warn!("Cannot report browser task manager result: {error}");
            }
        })
        .map_err(|error| format!("Cannot access the WebView: {error}"))?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Browser task manager request was interrupted.".to_owned())?
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned window and scope command arguments."
)]
fn action(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    action: &str,
    diagnostic: Option<frontend_diagnostics::FrontendDiagnostic>,
) -> Result<Option<Vec<String>>, String> {
    if scope.allows().is_empty() {
        return Err("The frontend origin is not authorized.".into());
    }
    let snapshot = bootstrap.snapshot()?;
    if matches!(action, "uncaught-error" | "unhandled-rejection") {
        authorize_document(&window, scope.allows())?;
        if snapshot.phase == StartupPhase::Ready {
            authorize_frontend(&snapshot, &window, scope.allows())?;
        }
        let kind = if action == "uncaught-error" {
            "uncaught error"
        } else {
            "unhandled rejection"
        };
        frontend_diagnostics::report(kind, diagnostic)?;
        return Ok(None);
    }
    authorize_frontend(&snapshot, &window, scope.allows())?;
    match action {
        "probe" => Ok(None),
        "status" => Ok(Some(snapshot.warnings)),
        "open-logs" => open_path(snapshot.logs_path, "logs").map(|()| None),
        "open-settings" => open_path(snapshot.settings_path, "settings file").map(|()| None),
        "quit" => {
            let hwnd = window.hwnd().map_err(|error| error.to_string())?.0;
            // SAFETY: GetForegroundWindow takes no arguments; its handle is only compared.
            if window.label() != "main" || !std::ptr::eq(unsafe { GetForegroundWindow() }, hwnd) {
                return Err(
                    "Quit shortcut is available only in the foreground main window.".into(),
                );
            }
            crate::bootstrap::request_quit(window.app_handle().clone(), bootstrap).map(|()| None)
        }
        _ => Err("Unknown desktop action.".into()),
    }
}

#[cfg(test)]
#[path = "frontend_tests.rs"]
mod tests;
