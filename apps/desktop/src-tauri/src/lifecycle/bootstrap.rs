use std::{
    io,
    os::windows::ffi::OsStrExt,
    path::Path,
    ptr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

use tauri::{AppHandle, Manager, State};
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

use crate::{
    connection::Connection,
    data_root,
    deletion_gate::{DeletionGate, DeletionGuard},
    desktop_runtime::{DesktopRuntime, StartupPaths},
    draft_quit::{AttachmentDraft, DraftQuit},
    startup_state::{StartupPhase, StartupSnapshot},
    updates::Updates,
};

#[path = "bootstrap_quit.rs"]
pub(crate) mod quit_control;

fn authorize_bootstrap(window: &tauri::WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|error| error.to_string())?;
    if is_bootstrap_document(window.label(), &url) {
        Ok(())
    } else {
        Err("The startup document is no longer active.".into())
    }
}

pub(crate) fn is_bootstrap_document(label: &str, url: &tauri::Url) -> bool {
    label == "main"
        && url.origin().ascii_serialization() == "http://tauri.localhost"
        && url.path() == "/bootstrap.html"
}

/// Coordinates the startup document and desktop lifecycle.
pub struct Bootstrap {
    runtime: Arc<DesktopRuntime>,
    remote_endpoint: Arc<Mutex<Option<String>>>,
    initialized: AtomicBool,
    frontend_opened: AtomicBool,
    local_started: AtomicBool,
    deletion_gate: Arc<DeletionGate>,
    draft_quit: Arc<DraftQuit>,
    updates: Arc<Updates>,
    repeat_sync: Arc<crate::global_repeat::RepeatSync>,
}

impl std::fmt::Debug for Bootstrap {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Bootstrap").finish_non_exhaustive()
    }
}

impl Bootstrap {
    /// Creates bootstrap state for the desktop owner.
    pub fn new(owner: String) -> Self {
        let remote_endpoint = Arc::new(Mutex::new(None));
        Self {
            runtime: Arc::new(DesktopRuntime::new(owner, Arc::clone(&remote_endpoint))),
            remote_endpoint,
            initialized: AtomicBool::new(false),
            frontend_opened: AtomicBool::new(false),
            local_started: AtomicBool::new(false),
            deletion_gate: Arc::new(DeletionGate::default()),
            draft_quit: Arc::new(DraftQuit::default()),
            updates: Arc::new(Updates::default()),
            repeat_sync: Arc::new(crate::global_repeat::RepeatSync::default()),
        }
    }

    /// Returns the current local or remote startup state.
    ///
    /// # Errors
    ///
    /// Returns an error if connection or startup state is unavailable.
    pub fn snapshot(&self) -> Result<StartupSnapshot, String> {
        if let Some(endpoint) = self.remote_endpoint()? {
            let local = self.runtime.snapshot().map_err(|error| error.to_string())?;
            return Ok(Self::remote_snapshot(
                endpoint,
                local,
                self.local_started.load(Ordering::SeqCst).into(),
            ));
        }
        self.runtime.snapshot().map_err(|error| error.to_string())
    }

    fn remote_snapshot(
        endpoint: String,
        local: StartupSnapshot,
        local_started: crate::quit::LocalBackend,
    ) -> StartupSnapshot {
        if matches!(local_started, crate::quit::LocalBackend::Started)
            && matches!(
                local.phase,
                StartupPhase::Stopping | StartupPhase::ShutdownError
            )
        {
            return local;
        }
        let mut warnings = local.warnings;
        if matches!(local_started, crate::quit::LocalBackend::Started)
            && local.phase == StartupPhase::Error
            && let Some(message) = local.message
        {
            warnings.push(format!("Local backend: {message}"));
        }
        StartupSnapshot {
            phase: StartupPhase::Ready,
            message: None,
            warnings,
            endpoint: Some(endpoint),
            retry_allowed: false,
            logs_path: None,
            settings_path: None,
        }
    }

    pub(crate) fn remote_endpoint(&self) -> Result<Option<String>, String> {
        self.remote_endpoint
            .lock()
            .map(|endpoint| endpoint.clone())
            .map_err(|_| "The desktop connection is unavailable.".to_owned())
    }

    pub(crate) fn feedback(&self) -> &crate::feedback_delivery::FeedbackDelivery {
        self.runtime.feedback()
    }

    pub(crate) fn repeat_sync(&self) -> &crate::global_repeat::RepeatSync {
        &self.repeat_sync
    }

    pub(crate) fn updates(&self) -> Arc<Updates> {
        Arc::clone(&self.updates)
    }

    pub(crate) fn draft_quit_reply(
        &self,
        id: &str,
        error: Option<String>,
        attachments: Vec<AttachmentDraft>,
        local_drafts: Option<u32>,
    ) -> Result<(), String> {
        self.draft_quit
            .respond(id, error, attachments, local_drafts)
    }

    pub(crate) fn begin_deletion(&self) -> io::Result<DeletionGuard> {
        self.deletion_gate.begin_deletion()
    }

    pub(crate) fn begin_deletion_decision(&self, id: String) -> io::Result<()> {
        self.deletion_gate.begin_decision(id)
    }

    pub(crate) fn deletion_decision_operation(&self, id: &str) -> io::Result<DeletionGuard> {
        self.deletion_gate.decision_operation(id)
    }

    pub(crate) fn end_deletion_decision(&self, id: &str) -> io::Result<()> {
        self.deletion_gate.end_decision(id)
    }

    pub(crate) fn deletion_navigation_started(&self) -> io::Result<()> {
        self.deletion_gate.navigation_started()
    }

    pub(crate) fn deletion_navigation_finished(&self) -> io::Result<()> {
        self.deletion_gate.navigation_finished()
    }

    pub(crate) fn deletion_runtime(&self) -> Arc<DesktopRuntime> {
        Arc::clone(&self.runtime)
    }

    pub(crate) fn runtime_info(
        &self,
        resolve_package: impl FnOnce() -> Result<crate::payload::PackageInfo, String>,
    ) -> Result<Option<Result<crate::payload::PackageInfo, String>>, String> {
        self.runtime.runtime_info(resolve_package)
    }

    pub(crate) fn record_frontend_ready(&self) {
        if let Err(error) = self.runtime.record_frontend_ready()
            && let Err(report) = self.runtime.report_diagnostics_failure(format!(
                "Cannot record WebView startup diagnostics: {error}"
            ))
        {
            log::warn!("Cannot report WebView diagnostics warning: {report}");
        }
    }

    pub(crate) fn deletion_active(&self) -> io::Result<bool> {
        self.deletion_gate.is_deleting()
    }

    fn start(&self, app: AppHandle) -> io::Result<()> {
        let resolver_app = app.clone();
        self.local_started.store(true, Ordering::SeqCst);
        self.runtime.start(app, move || {
            let executable = std::env::current_exe()?;
            let package_root = executable
                .parent()
                .ok_or_else(|| io::Error::other("Cannot determine the application directory"))?
                .to_path_buf();
            Ok(StartupPaths {
                package_root,
                resource_root: resolver_app.path().resource_dir().map_err(|error| {
                    io::Error::other(format!("Cannot resolve application resources: {error}"))
                })?,
                data_root: data_root::resolve_for_app(&resolver_app)?,
            })
        })?;
        Ok(())
    }

    pub(crate) fn prepare_local(&self, app: AppHandle) -> Result<Arc<DesktopRuntime>, String> {
        let state = self.runtime.snapshot().map_err(|error| error.to_string())?;
        if !self.local_started.load(Ordering::SeqCst)
            || state.phase == StartupPhase::Stopped
            || (state.phase == StartupPhase::Error && state.retry_allowed)
        {
            self.start(app).map_err(|error| error.to_string())?;
        } else if !matches!(state.phase, StartupPhase::Starting | StartupPhase::Ready) {
            return Err("The Local backend has not finished shutting down.".into());
        }
        Ok(Arc::clone(&self.runtime))
    }

    pub(crate) fn select_connection(
        &self,
        connection: Connection,
    ) -> Result<Option<String>, String> {
        let endpoint = match connection.validate()? {
            Connection::Remote { endpoint } => Some(endpoint),
            Connection::Local => {
                let state = self.runtime.snapshot().map_err(|error| error.to_string())?;
                if !self.local_started.load(Ordering::SeqCst) || state.phase != StartupPhase::Ready
                {
                    return Err("The Local backend is not ready.".into());
                }
                None
            }
        };
        let mut current = self
            .remote_endpoint
            .lock()
            .map_err(|_| "The desktop connection is unavailable.".to_owned())?;
        Ok(std::mem::replace(&mut *current, endpoint))
    }

    pub(crate) fn restore_connection(&self, endpoint: Option<String>) -> Result<(), String> {
        *self
            .remote_endpoint
            .lock()
            .map_err(|_| "The desktop connection is unavailable.".to_owned())? = endpoint;
        Ok(())
    }
}

/// Initializes the selected backend from the startup document.
///
/// # Errors
///
/// Returns an error if the document, connection, or local startup is invalid.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command handles and state"
)]
#[tauri::command]
pub fn bootstrap_initialize(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    connection: Option<Connection>,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    let connection = connection.unwrap_or_default().validate()?;
    if bootstrap.initialized.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    match connection {
        Connection::Local => bootstrap
            .start(app.clone())
            .map_err(|error| error.to_string())?,
        Connection::Remote { endpoint } => {
            *bootstrap
                .remote_endpoint
                .lock()
                .map_err(|_| "The desktop connection is unavailable.".to_owned())? = Some(endpoint);
        }
    }
    let main_app = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let bootstrap = main_app.state::<Bootstrap>();
        let result = main_app
            .get_webview_window("main")
            .ok_or_else(|| io::Error::other("The main window is unavailable"))
            .and_then(|window| {
                let hwnd = window
                    .hwnd()
                    .map_err(|error| io::Error::other(error.to_string()))?;
                let repeat_app = main_app.clone();
                crate::global_repeat::register(
                    hwnd.0.expose_provenance().cast_signed(),
                    move || {
                        let bootstrap = repeat_app.state::<Bootstrap>();
                        if let Err(error) = crate::global_repeat::request(
                            &repeat_app,
                            Arc::clone(&bootstrap.repeat_sync),
                            Arc::clone(bootstrap.runtime.feedback()),
                        ) {
                            bootstrap.feedback().report(
                                "announcement-repeat",
                                format!("Cannot repeat announcement: {error}"),
                            );
                        }
                    },
                )
            });
        if let Err(error) = result {
            bootstrap.feedback().report(
                "repeat-shortcut-registration",
                format!("Cannot register Alt+Ctrl+F9: {error}"),
            );
        }
    }) {
        bootstrap.feedback().report(
            "repeat-shortcut-registration",
            format!("Cannot register Alt+Ctrl+F9: {error}"),
        );
    }
    Ok(())
}

/// Returns the startup state to the startup document.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or state is unavailable.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command state"
)]
#[tauri::command]
pub fn bootstrap_snapshot(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<StartupSnapshot, String> {
    authorize_bootstrap(&window)?;
    bootstrap.snapshot()
}

/// Builds the authorized embedded frontend URL.
///
/// # Errors
///
/// Returns an error if the document, backend, or frontend assets are unavailable.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command handles and state"
)]
#[tauri::command]
pub fn bootstrap_open_frontend(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<String, String> {
    authorize_bootstrap(&window)?;
    let snapshot = bootstrap.snapshot()?;
    let endpoint = snapshot
        .endpoint
        .filter(|_| snapshot.phase == StartupPhase::Ready)
        .ok_or("The backend is not ready.")?;
    if !app
        .asset_resolver()
        .iter()
        .any(|(path, _)| path == "/index.html")
    {
        return Err("The embedded frontend is missing from the application.".into());
    }
    let origin = "http://tauri.localhost";
    crate::frontend::allow_origin(&app, origin).map_err(|error| error.to_string())?;
    let mut url =
        tauri::Url::parse(&format!("{origin}/index.html")).map_err(|error| error.to_string())?;
    url.query_pairs_mut().append_pair("backend", &endpoint);
    if bootstrap.remote_endpoint()?.is_some() {
        url.query_pairs_mut().append_pair("mode", "remote");
    }
    bootstrap.frontend_opened.store(true, Ordering::SeqCst);
    Ok(url.into())
}

/// Retries local startup from the startup document.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or retry is unavailable.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the owned window handle"
)]
#[tauri::command]
pub fn bootstrap_retry(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    retry(app, bootstrap)
}

/// Retries a finished local backend attempt.
///
/// # Errors
///
/// Returns an error if deletion is active, retry is unavailable, or startup fails.
#[expect(
    clippy::needless_pass_by_value,
    reason = "The existing public API takes Tauri state"
)]
pub fn retry(app: AppHandle, bootstrap: State<'_, Bootstrap>) -> Result<(), String> {
    if bootstrap
        .deletion_active()
        .map_err(|error| error.to_string())?
    {
        return Err("Wait for session deletion to finish before restarting the backend.".into());
    }
    let snapshot = bootstrap
        .runtime
        .snapshot()
        .map_err(|error| error.to_string())?;
    if snapshot.phase != StartupPhase::Error || !snapshot.retry_allowed {
        return Err("The previous backend attempt has not finished.".into());
    }
    bootstrap.start(app).map_err(|error| error.to_string())
}

/// Requests quit from the startup document.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or quit cannot start.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects the owned window handle"
)]
#[tauri::command]
pub fn bootstrap_quit(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    request_quit(app, bootstrap)
}

/// Starts the normal quit workflow.
///
/// # Errors
///
/// Returns an error if quit coordination cannot start.
#[expect(
    clippy::needless_pass_by_value,
    reason = "The existing public API takes Tauri handles and state by value"
)]
pub fn request_quit(app: AppHandle, bootstrap: State<'_, Bootstrap>) -> Result<(), String> {
    quit_control::request_quit_with_action(&app, &bootstrap, None)
}

pub(crate) fn request_update_install(
    app: &AppHandle,
    bootstrap: &State<'_, Bootstrap>,
) -> Result<(), String> {
    quit_control::request_update_install(app, bootstrap)
}

/// Requests force-quit confirmation after a failed shutdown.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or confirmation cannot start.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command state and window handles"
)]
#[tauri::command]
pub fn bootstrap_force_quit(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    let Some(quit) = bootstrap
        .deletion_gate
        .begin_quit()
        .map_err(|error| error.to_string())?
    else {
        return Ok(());
    };
    if bootstrap.snapshot()?.phase != StartupPhase::ShutdownError {
        return Err("The backend is not in failed shutdown.".into());
    }
    let runtime = Arc::clone(&bootstrap.runtime);
    let frontend_opened = bootstrap.frontend_opened.load(Ordering::SeqCst);
    thread::Builder::new()
        .name("goldfinch-force-quit".into())
        .spawn(move || {
            let _quit = quit;
            let result = crate::desktop_startup::confirm_stalled_shutdown_force(&app).and_then(
                |confirmed| {
                    if confirmed
                        && (!frontend_opened
                            || crate::desktop_startup::confirm_unchecked_local_drafts_quit(&app)?)
                    {
                        runtime.force_failed_shutdown()?;
                    }
                    Ok(())
                },
            );
            if let Err(error) = result {
                crate::desktop_startup::report_failure(&error.to_string());
            }
        })
        .map_err(|error| format!("Cannot start the force-Quit confirmation: {error}"))?;
    Ok(())
}

/// Records the startup document's response to a draft quit check.
///
/// # Errors
///
/// Returns an error if the document or response is invalid.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command state and window handles"
)]
#[tauri::command]
pub fn bootstrap_draft_quit_reply(
    window: tauri::WebviewWindow,
    bootstrap: State<'_, Bootstrap>,
    request_id: String,
    error: Option<String>,
    attachments: Option<Vec<AttachmentDraft>>,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    bootstrap.draft_quit_reply(&request_id, error, attachments.unwrap_or_default(), None)
}

/// Cancels a pending shutdown from the startup document.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or cancellation fails.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command state and window handles"
)]
#[tauri::command]
pub fn bootstrap_cancel_quit(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    bootstrap
        .runtime
        .cancel_shutdown()
        .map_err(|error| error.to_string())
}

pub(crate) fn open_path(path: Option<String>, label: &str) -> Result<(), String> {
    let path = path.ok_or_else(|| format!("{label} path is not available yet."))?;
    let wide: Vec<u16> = Path::new(&path)
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    // SAFETY: The path is NUL-terminated and remains alive for the shell call.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            ptr::null(),
            wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    }
    .expose_provenance()
    .cast_signed();
    if result <= 32 {
        return Err(format!(
            "Cannot open {label}: {path} (Windows error {result})."
        ));
    }
    Ok(())
}

/// Opens the application log directory.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or the path cannot be opened.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command state and window handles"
)]
#[tauri::command]
pub fn bootstrap_open_logs(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    let snapshot = bootstrap
        .runtime
        .snapshot()
        .map_err(|error| error.to_string())?;
    open_path(snapshot.logs_path, "logs")
}

/// Opens the application settings file.
///
/// # Errors
///
/// Returns an error if the document is unauthorized or the path cannot be opened.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned command state and window handles"
)]
#[tauri::command]
pub fn bootstrap_open_settings(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    authorize_bootstrap(&window)?;
    let snapshot = bootstrap
        .runtime
        .snapshot()
        .map_err(|error| error.to_string())?;
    open_path(snapshot.settings_path, "settings file")
}

#[cfg(test)]
#[path = "bootstrap_tests.rs"]
mod tests;
