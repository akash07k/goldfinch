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
    native_logging::native_log_builder,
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

}

