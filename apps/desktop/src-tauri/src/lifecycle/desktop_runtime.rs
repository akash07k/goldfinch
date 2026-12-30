use std::{
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64},
        mpsc::{self, Receiver, Sender, TryRecvError},
    },
    thread,
    time::Duration,
};

use tauri::{AppHandle, Manager};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

#[path = "desktop_runtime_control.rs"]
mod control;
#[path = "desktop_runtime_types.rs"]
mod types;
pub use types::{DeletionReservation, StartupPaths};

use crate::{
    backend_attempt::{BackendAttempt, BackendLaunch},
    bootstrap::Bootstrap,
    desktop_startup,
    desktop_switch::SwitchRequest,
    feedback_delivery::FeedbackDelivery,
    log_runs::{LogRun, create_log_run},
    native_logging::{DebugLogging, native_log_builder},
    payload::{self, Payload},
    startup_state::{StartupPhase, StartupSnapshot, StartupState},
    startup_supervisor::{self, RuntimeCommand},
    updates::PreparedUpdate,
};

const RUNTIME_TIMEOUT: Duration = Duration::from_secs(5);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
struct Resources {
    paths: Option<StartupPaths>,
    run: Option<LogRun>,
    debug: Option<Arc<AtomicBool>>,
    package_info: Option<Result<payload::PackageInfo, String>>,
}

/// Owns desktop backend startup, shutdown, feedback, and deletion coordination.
pub struct DesktopRuntime {
    state: Arc<Mutex<StartupState>>,
    resources: Mutex<Resources>,
    shutdown: Mutex<Option<Sender<RuntimeCommand>>>,
    pending_action: Mutex<Option<AfterShutdown>>,
    deletion_id: AtomicU64,
    feedback: Arc<FeedbackDelivery>,
    owner: String,
}

pub(crate) enum AfterShutdown {
    Update(Box<PreparedUpdate>),
    Switch(SwitchRequest),
}

impl AfterShutdown {
    pub(crate) fn finish_without_backend(self) -> io::Result<()> {
        match self {
            Self::Switch(request) => request.ready(),
            Self::Update(_) => Err(io::Error::other(
                "The backend is not ready to install an update.",
            )),
        }
    }
}

impl std::fmt::Debug for DesktopRuntime {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("DesktopRuntime")
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Copy)]
enum FailureKind {
    Startup,
    Shutdown,
}

#[derive(Clone, Copy)]
enum StopKind {
    Regular,
    FailedShutdown,
}

fn text(path: &Path) -> io::Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| io::Error::other(format!("Path is not valid Unicode: {}", path.display())))
}

fn is_foreground(app: &AppHandle) -> io::Result<bool> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let hwnd = window
        .hwnd()
        .map_err(|error| io::Error::other(error.to_string()))?;
    // SAFETY: GetForegroundWindow takes no pointers and returns an opaque window handle.
    Ok(std::ptr::eq(unsafe { GetForegroundWindow() }, hwnd.0))
}

fn show_runtime_failure(app: &AppHandle, kind: FailureKind) {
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

impl DesktopRuntime {
    /// Creates a runtime for the given owner and remote endpoint.
    pub fn new(owner: String, remote_endpoint: Arc<Mutex<Option<String>>>) -> Self {
        let state = Arc::new(Mutex::new(StartupState::default()));
        Self {
            feedback: Arc::new(FeedbackDelivery::with_connection(
                Arc::clone(&state),
                remote_endpoint,
            )),
            state,
            resources: Mutex::new(Resources::default()),
            shutdown: Mutex::new(None),
            pending_action: Mutex::new(None),
            deletion_id: AtomicU64::new(0),
            owner,
        }
    }

    /// Returns the current startup state.
    ///
    /// # Errors
    ///
    /// Returns an error if startup state is unavailable.
    pub fn snapshot(&self) -> io::Result<StartupSnapshot> {
        Ok(self
            .state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?
            .snapshot())
    }

    pub(crate) fn feedback(&self) -> &Arc<FeedbackDelivery> {
        &self.feedback
    }

    pub(crate) fn runtime_info(
        &self,
        resolve_package: impl FnOnce() -> Result<payload::PackageInfo, String>,
    ) -> Result<Option<Result<payload::PackageInfo, String>>, String> {
        let mut resources = self
            .resources
            .lock()
            .map_err(|_| "Startup resources are unavailable".to_string())?;
        if resources.package_info.is_none() {
            resources.package_info = Some(resolve_package());
        }
        Ok(resources.package_info.clone())
    }

    pub(crate) fn record_frontend_ready(&self) -> io::Result<()> {
        let resources = self
            .resources
            .lock()
            .map_err(|_| io::Error::other("Startup resources are unavailable"))?;
        if let Some(run) = &resources.run {
            run.set_webview_startup(tauri::webview_version().map_err(|error| error.to_string()))?;
        }
        Ok(())
    }

    pub(crate) fn report_diagnostics_failure(&self, message: String) -> io::Result<()> {
        log::warn!("{message}");
        self.state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?
            .warn(message);
        Ok(())
    }

    /// Starts a backend attempt on a worker thread.
    ///
    /// # Errors
    ///
    /// Returns an error if the attempt cannot be prepared or the worker cannot start.
    #[expect(
        clippy::print_stderr,
        reason = "Startup may fail before native logging is installed"
    )]
    pub fn start(
        self: &Arc<Self>,
        app: AppHandle,
        resolve: impl FnOnce() -> io::Result<StartupPaths> + Send + 'static,
    ) -> io::Result<()> {
        let mut shutdown = self
            .shutdown
            .lock()
            .map_err(|_| io::Error::other("Shutdown control is unavailable"))?;
        self.state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?
            .begin()?;
        if let Err(error) = self.feedback.reset_session_names() {
            let mut state = self
                .state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?;
            state.fail(format!("Cannot reset session names: {error}"));
            state.finish();
            return Err(error);
        }
        let (sender, receiver) = mpsc::channel();
        *shutdown = Some(sender);
        drop(shutdown);
        let runtime = Arc::clone(self);
        if let Err(error) = thread::Builder::new()
            .name("goldfinch-startup".into())
            .spawn(move || {
                let result = runtime.run_attempt(&app, resolve, receiver);
                let result = match (result, runtime.feedback.reset_session_names()) {
                    (Ok(()), reset) => reset,
                    (Err(error), Ok(())) => Err(error),
                    (Err(error), Err(reset)) => Err(io::Error::other(format!(
                        "{error}; cannot reset session names: {reset}"
                    ))),
                };
                if let Err(error) = result {
                    if let Err(cancel) = runtime.cancel_pending_switch() {
                        desktop_startup::report_failure(&format!(
                            "Cannot cancel the executable switch: {cancel}"
                        ));
                    }
                    if let Ok(mut state) = runtime.state.lock() {
                        let phase = state.snapshot().phase;
                        state.fail(error.to_string());
                        state.finish();
                        drop(state);
                        if phase == StartupPhase::Ready {
                            show_runtime_failure(&app, FailureKind::Startup);
                        }
                        if phase == StartupPhase::Stopping {
                            desktop_startup::show_shutdown_failure(&app);
                        }
                    } else {
                        eprintln!("Goldfinch startup failed: {error}");
                    }
                } else if let Err(error) = runtime.finish_attempt(&app) {
                    if let Err(cancel) = runtime.cancel_pending_switch() {
                        desktop_startup::report_failure(&format!(
                            "Cannot cancel the executable switch: {cancel}"
                        ));
                    }
                    desktop_startup::show_shutdown_failure(&app);
                    desktop_startup::report_failure(&error.to_string());
                }
            })
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?;
            state.fail(format!("Cannot start the startup worker: {error}"));
            state.finish();
            return Err(error);
        }
        Ok(())
    }

    /// Requests graceful backend shutdown.
    ///
    /// # Errors
    ///
    /// Returns an error if shutdown cannot be requested.
    pub fn request_shutdown(&self) -> io::Result<()> {
        self.request_stop(RuntimeCommand::Shutdown, StopKind::Regular, None)
    }

    /// Requests shutdown before launching a prepared update.
    ///
    /// # Errors
    ///
    /// Returns an error if shutdown cannot be requested.
    pub fn request_update_shutdown(&self, update: PreparedUpdate) -> io::Result<()> {
        self.request_stop(
            RuntimeCommand::Shutdown,
            StopKind::Regular,
            Some(AfterShutdown::Update(Box::new(update))),
        )
    }

    pub(crate) fn request_switch_shutdown(
        &self,
        app: &AppHandle,
        request: SwitchRequest,
    ) -> io::Result<()> {
        let finished = self.prepare_switch_shutdown(request)?;
        desktop_startup::show_bootstrap(app)
            .map_err(|error| io::Error::other(error.to_string()))?;
        finished
            .send(())
            .map_err(|_| io::Error::other("The executable switch was canceled during shutdown."))
    }

    fn prepare_switch_shutdown(&self, mut request: SwitchRequest) -> io::Result<Sender<()>> {
        let finished = request.wait_for_quit();
        self.request_stop(
            RuntimeCommand::Shutdown,
            StopKind::Regular,
            Some(AfterShutdown::Switch(request)),
        )?;
        Ok(finished)
    }

    /// Requests immediate backend termination.
    ///
    /// # Errors
    ///
    /// Returns an error if termination cannot be requested.
    pub fn request_force_quit(&self) -> io::Result<()> {
        self.request_stop(RuntimeCommand::ForceQuit, StopKind::Regular, None)
    }

    /// Forces termination after an earlier shutdown failure.
    ///
    /// # Errors
    ///
    /// Returns an error if termination cannot be requested.
    pub fn force_failed_shutdown(&self) -> io::Result<()> {
        self.request_stop(RuntimeCommand::ForceQuit, StopKind::FailedShutdown, None)
    }

    /// Waits for the shutdown deadline and checks whether it has expired.
    ///
    /// # Errors
    ///
    /// Returns an error if startup state is unavailable.
    pub fn wait_for_shutdown_timeout(&self) -> io::Result<bool> {
        thread::sleep(SHUTDOWN_TIMEOUT);
        Ok(self
            .state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?
            .shutdown_timed_out(SHUTDOWN_TIMEOUT))
    }

    fn request_stop(
        &self,
        command: RuntimeCommand,
        kind: StopKind,
        action: Option<AfterShutdown>,
    ) -> io::Result<()> {
        let shutdown = self
            .shutdown
            .lock()
            .map_err(|_| io::Error::other("Shutdown control is unavailable"))?;
        let sender = shutdown
            .as_ref()
            .ok_or_else(|| io::Error::other("No backend attempt is active"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?;
        let mut pending = self
            .pending_action
            .lock()
            .map_err(|_| io::Error::other("Pending update state is unavailable"))?;
        let preserve_pending = if matches!(kind, StopKind::FailedShutdown) {
            state.force_stopping()?;
            false
        } else if matches!(action, Some(AfterShutdown::Update(_))) {
            state.stopping_for_update()?;
            false
        } else if action.is_some() {
            if !matches!(
                state.snapshot().phase,
                StartupPhase::Starting | StartupPhase::Ready
            ) {
                return Err(io::Error::other(
                    "The backend is already stopping or needs recovery.",
                ));
            }
            state.stopping()?;
            false
        } else {
            state.stopping()?
        };
        if !preserve_pending {
            *pending = action;
        }
        if let Err(error) = sender.send(command) {
            let error = io::Error::other(format!("Cannot request shutdown: {error}"));
            state.fail(error.to_string());
            *pending = None;
            return Err(error);
        }
        Ok(())
    }

    /// Cancels shutdown and clears any pending update.
    ///
    /// # Errors
    ///
    /// Returns an error if state is unavailable or shutdown cannot be canceled.
    pub fn cancel_shutdown(&self) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?;
        let mut pending = self
            .pending_action
            .lock()
            .map_err(|_| io::Error::other("Pending update state is unavailable"))?;
        state.cancel_shutdown()?;
        *pending = None;
        Ok(())
    }

    fn finish_attempt(&self, app: &AppHandle) -> io::Result<()> {
        let action = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?;
            if state.snapshot().phase != StartupPhase::Stopped {
                *self
                    .pending_action
                    .lock()
                    .map_err(|_| io::Error::other("Pending update state is unavailable"))? = None;
                return Ok(());
            }
            let update_expected = state.take_action_after_shutdown();
            let pending = self
                .pending_action
                .lock()
                .map_err(|_| io::Error::other("Pending action state is unavailable"))?
                .take();
            match (update_expected, pending) {
                (true, Some(action @ AfterShutdown::Update(_)))
                | (false, Some(action @ AfterShutdown::Switch(_))) => Ok(Some(action)),
                (true, _) => Err("The pending update is unavailable".to_owned()),
                (false, _) => Ok(None),
            }
        };
        let result = action.and_then(|action| match action {
            Some(AfterShutdown::Update(update)) => update.launch(),
            Some(AfterShutdown::Switch(request)) => {
                request.ready().map_err(|error| error.to_string())
            }
            None => Ok(()),
        });
        if let Err(error) = result {
            let mut state = self
                .state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?;
            state.fail(error.clone());
            state.finish();
            drop(state);
            desktop_startup::show_bootstrap(app).map_err(|navigation| {
                io::Error::other(format!("{error}; cannot show recovery: {navigation}"))
            })?;
            return Err(io::Error::other(error));
        }

        app.exit(0);
        Ok(())
    }

    fn cancel_pending_switch(&self) -> io::Result<()> {
        let mut pending = self
            .pending_action
            .lock()
            .map_err(|_| io::Error::other("Pending action state is unavailable"))?;
        if matches!(*pending, Some(AfterShutdown::Switch(_))) {
            *pending = None;
        }
        Ok(())
    }

    fn prepare(
        &self,
        app: &AppHandle,
        resolve: impl FnOnce() -> io::Result<StartupPaths>,
    ) -> io::Result<(StartupPaths, String, PathBuf, Arc<AtomicBool>, Payload)> {
        let mut resources = self
            .resources
            .lock()
            .map_err(|_| io::Error::other("Startup resources are unavailable"))?;
        if resources.paths.is_none() {
            let paths = resolve()?;
            if !paths.package_root.is_absolute()
                || !paths.resource_root.is_absolute()
                || !paths.data_root.is_absolute()
            {
                return Err(io::Error::other("Startup paths must be absolute"));
            }
            self.state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?
                .paths(
                    Some(text(&paths.data_root.join("logs"))?),
                    Some(text(&paths.data_root.join("settings.toml"))?),
                );
            resources.paths = Some(paths);
        }
        let paths = resources.paths.as_ref().expect("resolved paths").clone();
        if resources.run.is_none() {
            let run = create_log_run(&paths.data_root)?;
            if let Some(warning) = &run.prune_warning {
                self.state
                    .lock()
                    .map_err(|_| io::Error::other("Startup state is unavailable"))?
                    .warn(warning.clone());
            }
            resources.run = Some(run);
        }
        if resources.debug.is_none() {
            let run = resources.run.as_ref().expect("created log run");
            let (builder, debug) = native_log_builder(&run.directory, DebugLogging::Disabled);
            app.plugin(builder.build()).map_err(|error| {
                io::Error::other(format!("Cannot initialize native logging: {error}"))
            })?;
            if let Some(warning) = &run.prune_warning {
                log::warn!("{warning}");
            }
            resources.debug = Some(debug);
        }
        let run = resources.run.as_ref().expect("created log run");
        let id = run.id.clone();
        let directory = run.directory.clone();
        let debug = Arc::clone(resources.debug.as_ref().expect("initialized logger"));
        self.feedback.initialize_sounds(
            &paths.data_root,
            &paths
                .resource_root
                .join("app")
                .join("backend")
                .join("sounds"),
        );
        resources.package_info = None;
        let payload = payload::inspect(&paths.package_root, &paths.resource_root)?;
        payload::check_runtime_version(&payload.backend, &payload.bun_version, RUNTIME_TIMEOUT)?;
        resources.package_info =
            Some(payload::package_info(&payload).map_err(|error| error.to_string()));
        if let Err(error) = resources
            .run
            .as_ref()
            .expect("created log run")
            .set_package_identity(
                &payload,
                resources
                    .package_info
                    .as_ref()
                    .and_then(|result| result.as_ref().ok()),
            )
        {
            self.report_diagnostics_failure(format!("Cannot update log run manifest: {error}"))?;
        }
        Ok((paths, id, directory, debug, payload))
    }

    #[expect(
        clippy::match_same_arms,
        reason = "Deletion replies use distinct success types and cannot share a match binding"
    )]
    fn run_attempt(
        &self,
        app: &AppHandle,
        resolve: impl FnOnce() -> io::Result<StartupPaths>,
        shutdown: Receiver<RuntimeCommand>,
    ) -> io::Result<()> {
        let (paths, run_id, run_directory, debug, payload) = self.prepare(app, resolve)?;
        match shutdown.try_recv() {
            Ok(RuntimeCommand::Shutdown | RuntimeCommand::ForceQuit) => {
                self.state
                    .lock()
                    .map_err(|_| io::Error::other("Startup state is unavailable"))?
                    .finish_shutdown();
                return Ok(());
            }
            Ok(RuntimeCommand::CheckQuit(reply)) => {
                let _ = reply.send(Err(io::Error::other("Backend is not ready to check Quit")));
            }
            Ok(RuntimeCommand::CancelQuit(reply)) => {
                let _ = reply.send(Err(io::Error::other("Backend is not ready to cancel Quit")));
            }
            Ok(RuntimeCommand::BeginDeletion { reply, .. }) => {
                let _ = reply.send(Err(io::Error::other("Backend is not ready for deletion")));
            }
            Ok(RuntimeCommand::FinishDeletion { reply, .. }) => {
                let _ = reply.send(Err(io::Error::other("Backend is not ready for deletion")));
            }
            Ok(RuntimeCommand::AbandonDeletion { .. }) => {}
            Err(TryRecvError::Empty | TryRecvError::Disconnected) => {}
        }
        let launch = BackendLaunch {
            executable: payload.backend,
            arguments: Vec::new(),
            pi_resources: payload.pi_resources,
            owner: self.owner.clone(),
            pipe: format!(r"\\.\pipe\Goldfinch.{}.{}", std::process::id(), run_id),
            data_root: text(&paths.data_root)?,
            run_directory: text(&run_directory)?,
            run_id,
            sounds_directory: text(
                &paths
                    .resource_root
                    .join("app")
                    .join("backend")
                    .join("sounds"),
            )?,
            frontend_directory: text(&paths.resource_root.join("app").join("frontend"))?,
            app_version: payload.app_version,
        };
        let attempt = BackendAttempt::spawn(launch, STARTUP_TIMEOUT)?;
        startup_supervisor::supervise(
            attempt,
            Arc::clone(&self.state),
            debug,
            shutdown,
            SHUTDOWN_TIMEOUT,
            |stopping| {
                if stopping && let Err(error) = self.cancel_pending_switch() {
                    desktop_startup::report_failure(&format!(
                        "Cannot cancel the executable switch: {error}"
                    ));
                }
                show_runtime_failure(
                    app,
                    if stopping {
                        FailureKind::Shutdown
                    } else {
                        FailureKind::Startup
                    },
                );
            },
            |feedback| {
                let app = app.clone();
                self.feedback.deliver(feedback, move || is_foreground(&app))
            },
            |mute| self.feedback.initialize_mute(mute),
            |session_id, name| self.feedback.update_session_name(session_id, name),
        )
    }
}

#[cfg(test)]
#[path = "desktop_runtime_tests.rs"]
mod tests;
