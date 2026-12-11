use std::{
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError},
    },
    thread,
    time::Duration,
};

use tauri::{AppHandle, Manager};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::{
    backend_attempt::{BackendAttempt, BackendLaunch},
    bootstrap::Bootstrap,
    control_message::QuitState,
    desktop_startup,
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

#[derive(Clone)]
pub struct StartupPaths {
    pub package_root: PathBuf,
    pub resource_root: PathBuf,
    pub data_root: PathBuf,
}

#[derive(Default)]
struct Resources {
    paths: Option<StartupPaths>,
    run: Option<LogRun>,
    debug: Option<Arc<AtomicBool>>,
}

pub struct DesktopRuntime {
    state: Arc<Mutex<StartupState>>,
    resources: Mutex<Resources>,
    shutdown: Mutex<Option<Sender<RuntimeCommand>>>,
    pending_update: Mutex<Option<PreparedUpdate>>,
    deletion_id: AtomicU64,
    feedback: Arc<FeedbackDelivery>,
    owner: String,
}

pub struct DeletionReservation {
    id: String,
    token: String,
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
    Ok(std::ptr::eq(unsafe { GetForegroundWindow() }, hwnd.0))
}

fn show_runtime_failure(app: &AppHandle, stopping: bool) {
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
    if (stopping || !remote_selected)
        && let Err(error) = desktop_startup::show_bootstrap(app)
    {
        desktop_startup::report_failure(&error.to_string());
    }
    if stopping {
        desktop_startup::show_shutdown_failure(app);
    }
}

impl DesktopRuntime {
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
            pending_update: Mutex::new(None),
            deletion_id: AtomicU64::new(0),
            owner,
        }
    }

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
                    if let Ok(mut state) = runtime.state.lock() {
                        let phase = state.snapshot().phase;
                        state.fail(error.to_string());
                        state.finish();
                        drop(state);
                        if phase == StartupPhase::Ready {
                            show_runtime_failure(&app, false);
                        }
                        if phase == StartupPhase::Stopping {
                            desktop_startup::show_shutdown_failure(&app);
                        }
                    } else {
                        eprintln!("Goldfinch startup failed: {error}");
                    }
                } else {
                    if let Err(error) = runtime.finish_attempt(&app) {
                        desktop_startup::show_shutdown_failure(&app);
                        desktop_startup::report_failure(&error.to_string());
                    }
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

    pub fn request_shutdown(&self) -> io::Result<()> {
        self.request_stop(RuntimeCommand::Shutdown, false, None)
    }

    pub fn request_update_shutdown(&self, update: PreparedUpdate) -> io::Result<()> {
        self.request_stop(RuntimeCommand::Shutdown, false, Some(update))
    }

    pub fn request_force_quit(&self) -> io::Result<()> {
        self.request_stop(RuntimeCommand::ForceQuit, false, None)
    }

    pub fn force_failed_shutdown(&self) -> io::Result<()> {
        self.request_stop(RuntimeCommand::ForceQuit, true, None)
    }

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
        failed_shutdown: bool,
        update: Option<PreparedUpdate>,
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
            .pending_update
            .lock()
            .map_err(|_| io::Error::other("Pending update state is unavailable"))?;
        let preserve_pending = if failed_shutdown {
            state.force_stopping()?;
            false
        } else if update.is_some() {
            state.stopping_for_update()?;
            false
        } else {
            state.stopping()?
        };
        if !preserve_pending {
            *pending = update;
        }
        if let Err(error) = sender.send(command) {
            let error = io::Error::other(format!("Cannot request shutdown: {error}"));
            state.fail(error.to_string());
            *pending = None;
            return Err(error);
        }
        Ok(())
    }

    pub fn check_quit(&self) -> io::Result<QuitState> {
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::CheckQuit(reply))?;
        match result.recv_timeout(SHUTDOWN_TIMEOUT) {
            Ok(result) => result,
            Err(RecvTimeoutError::Disconnected) => {
                Err(io::Error::other("The backend Quit check was interrupted"))
            }
            Err(RecvTimeoutError::Timeout) => Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "The backend did not answer the Quit check.",
            )),
        }
    }

    pub fn cancel_quit(&self) -> io::Result<()> {
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::CancelQuit(reply))?;
        result.recv_timeout(SHUTDOWN_TIMEOUT).map_err(|error| {
            io::Error::other(format!("Cannot confirm Quit cancellation: {error}"))
        })?
    }

    pub fn begin_session_deletion(
        &self,
        cwd: String,
        session_file: String,
        session_id: String,
        token: Option<String>,
    ) -> io::Result<DeletionReservation> {
        let id = format!(
            "delete-{}",
            self.deletion_id.fetch_add(1, Ordering::Relaxed)
        );
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::BeginDeletion {
            id: id.clone(),
            cwd,
            session_file,
            session_id,
            token,
            reply,
        })?;
        match result.recv_timeout(SHUTDOWN_TIMEOUT) {
            Ok(result) => result.map(|token| DeletionReservation { id, token }),
            Err(error) => {
                self.send_control(RuntimeCommand::AbandonDeletion {
                    id,
                    confirmed: false,
                })
                    .map_err(|release| io::Error::other(format!(
                        "Cannot prepare session deletion: {error}; cannot cancel the request: {release}"
                    )))?;
                Err(io::Error::other(format!(
                    "Cannot prepare session deletion: {error}. No file was deleted."
                )))
            }
        }
    }

    pub fn finish_session_deletion(
        &self,
        reservation: DeletionReservation,
        deleted: bool,
    ) -> io::Result<()> {
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::FinishDeletion {
            token: reservation.token,
            deleted,
            reply,
        })?;
        let outcome = result
            .recv_timeout(SHUTDOWN_TIMEOUT)
            .map_err(|error| {
                io::Error::other(format!(
                    "Cannot confirm session deletion was released: {error}"
                ))
            })
            .and_then(|result| result);
        if outcome.is_err() {
            self.send_control(RuntimeCommand::AbandonDeletion {
                id: reservation.id,
                confirmed: deleted,
            })
            .map_err(|error| {
                io::Error::other(format!(
                    "{}; cannot cancel the reservation: {error}",
                    outcome.as_ref().unwrap_err()
                ))
            })?;
        }
        outcome
    }

    fn send_control(&self, command: RuntimeCommand) -> io::Result<()> {
        self.shutdown
            .lock()
            .map_err(|_| io::Error::other("Shutdown control is unavailable"))?
            .as_ref()
            .ok_or_else(|| io::Error::other("No backend attempt is active"))?
            .send(command)
            .map_err(|error| io::Error::other(format!("Cannot send backend control: {error}")))
    }

    pub fn cancel_shutdown(&self) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Startup state is unavailable"))?;
        let mut pending = self
            .pending_update
            .lock()
            .map_err(|_| io::Error::other("Pending update state is unavailable"))?;
        state.cancel_shutdown()?;
        *pending = None;
        Ok(())
    }

    fn finish_attempt(&self, app: &AppHandle) -> io::Result<()> {
        let update = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?;
            if state.snapshot().phase != StartupPhase::Stopped {
                *self
                    .pending_update
                    .lock()
                    .map_err(|_| io::Error::other("Pending update state is unavailable"))? = None;
                return Ok(());
            }
            if state.take_update_after_shutdown() {
                self.pending_update
                    .lock()
                    .map_err(|_| "Pending update state is unavailable".to_owned())
                    .and_then(|mut pending| {
                        pending
                            .take()
                            .map(Some)
                            .ok_or_else(|| "The pending update is unavailable".to_owned())
                    })
            } else {
                Ok(None)
            }
        };
        let result = update.and_then(|update| match update {
            Some(update) => update.launch(),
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
            resources.run = Some(create_log_run(&paths.data_root)?);
        }
        if resources.debug.is_none() {
            let run = resources.run.as_ref().expect("created log run");
            let (builder, debug) = native_log_builder(&run.directory, DebugLogging::Disabled);
            app.plugin(builder.build()).map_err(|error| {
                io::Error::other(format!("Cannot initialize native logging: {error}"))
            })?;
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
        let payload = payload::inspect(&paths.package_root, &paths.resource_root)?;
        payload::check_runtime_version(&payload.backend, &payload.bun_version, RUNTIME_TIMEOUT)?;
        Ok((paths, id, directory, debug, payload))
    }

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
            |stopping| show_runtime_failure(app, stopping),
            |feedback| {
                let app = app.clone();
                self.feedback.deliver(feedback, move || is_foreground(&app))
            },
            |session_id, name| self.feedback.update_session_name(session_id, name),
        )
    }
}

#[cfg(test)]
#[path = "desktop_runtime_tests.rs"]
mod tests;
