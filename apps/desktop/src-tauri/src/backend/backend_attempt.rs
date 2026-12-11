use std::{
    ffi::OsString,
    fmt, io,
    path::PathBuf,
    process::ExitStatus,
    sync::mpsc::RecvTimeoutError,
    time::{Duration, Instant},
};

use crate::{
    backend_child::BackendChild,
    control_message::{
        BackendControl, BeginDeletionResult, FinishDeletionResult, ParentControl, QuitState,
    },
    control_pipe::{ControlPipe, interrupt_pending_accept},
    control_reader::{ControlEvent, ControlReader},
    feedback_coordinator::ConversationFeedback,
    startup_handshake::{HandshakeAction, StartupHandshake},
};

/// Inputs required to spawn a backend and send its start message.
#[derive(Debug)]
pub struct BackendLaunch {
    /// Backend executable path.
    pub executable: PathBuf,
    /// Arguments passed to the executable.
    pub arguments: Vec<OsString>,
    /// Directory containing bundled Pi resources.
    pub pi_resources: PathBuf,
    /// Ownership marker name.
    pub owner: String,
    /// Control pipe name.
    pub pipe: String,
    /// Application data root.
    pub data_root: String,
    /// Directory for logs from this run.
    pub run_directory: String,
    /// Identifier for this run.
    pub run_id: String,
    /// Directory containing bundled sounds.
    pub sounds_directory: String,
    /// Directory containing the frontend.
    pub frontend_directory: String,
    /// Desktop application version.
    pub app_version: String,
}

/// Event observed while starting or supervising a backend.
#[derive(Debug)]
#[non_exhaustive]
pub enum BackendEvent {
    /// Backend debug logging setting.
    LogLevel(bool),
    /// Backend endpoint after startup.
    Ready(String),
    /// Local network listener state and optional error.
    LocalNetworkStatus(bool, Option<String>),
    /// Conversation feedback has been enabled.
    ConversationFeedbackEnabled,
    /// Feedback associated with a conversation or provider operation.
    ConversationFeedback(ConversationFeedback),
    /// Updated session display name.
    ConversationSessionName(String, Option<String>),
    /// State needed for a quit decision.
    QuitState(QuitState),
    /// Quit preparation was canceled.
    QuitCanceled,
    /// Result of reserving a session deletion.
    SessionDeletionBegun(String, BeginDeletionResult),
    /// Result of finishing a session deletion.
    SessionDeletionFinished(String, FinishDeletionResult),
    /// Startup or operational failure reported by the backend.
    Failure(BackendControl),
    /// Startup timed out and termination was attempted.
    TimedOut {
        /// Failure to terminate the child, if any.
        termination_error: Option<io::Error>,
    },
    /// Child exited and its control reader and output were collected.
    Exited {
        /// Child process exit status.
        status: ExitStatus,
        /// Retained standard-error output.
        stderr_tail: Vec<u8>,
        /// Whether startup timeout caused termination.
        forced: bool,
    },
}

#[derive(Clone, Copy, PartialEq)]
enum StopReason {
    Error,
    Shutdown,
    ForceQuit,
    Timeout,
}

/// Owns one backend child process and its startup handshake.
pub struct BackendAttempt {
    child: BackendChild,
    reader: Option<ControlReader>,
    launch: BackendLaunch,
    handshake: StartupHandshake,
    deadline: Instant,
    stop: Option<StopReason>,
    exit: Option<ExitStatus>,
    reader_closed: bool,
}

impl fmt::Debug for BackendAttempt {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("BackendAttempt")
            .field("reader_closed", &self.reader_closed)
            .field("exit", &self.exit)
            .finish_non_exhaustive()
    }
}

impl BackendAttempt {
    /// Spawns the backend and starts its control reader.
    ///
    /// # Errors
    ///
    /// Returns an error if the timeout is invalid or the pipe or child cannot be created.
    pub fn spawn(launch: BackendLaunch, timeout: Duration) -> io::Result<Self> {
        let deadline = Instant::now().checked_add(timeout).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid backend startup timeout",
            )
        })?;
        let pipe = ControlPipe::create(&launch.pipe)?;
        let child = BackendChild::spawn(
            &launch.executable,
            &launch.arguments,
            &launch.owner,
            &launch.pipe,
            Some(&launch.pi_resources),
        )?;
        let reader = ControlReader::start(pipe, child.id());
        Ok(Self {
            child,
            reader: Some(reader),
            launch,
            handshake: StartupHandshake::default(),
            deadline,
            stop: None,
            exit: None,
            reader_closed: false,
        })
    }

    /// Polls the child and control reader for the next event.
    ///
    /// # Errors
    ///
    /// Returns an error if the attempt has finished or an operation on the child,
    /// control pipe, or output fails.
    ///
    /// # Panics
    ///
    /// Panics if the active control reader is missing, violating the attempt invariant.
    pub fn poll(&mut self) -> io::Result<Option<BackendEvent>> {
        if self.is_finished() {
            return Err(io::Error::other("Backend attempt is already finished"));
        }
        if self.exit.is_none()
            && let Some(status) = self.child.try_wait()?
        {
            self.child.close_input();
            interrupt_pending_accept(&self.launch.pipe)?;
            self.exit = Some(status);
        }
        if self.exit.is_none()
            && (!self.handshake.is_ready() || self.handshake.feedback_pending())
            && !self.handshake.has_failed()
            && self.stop.is_none()
            && Instant::now() >= self.deadline
        {
            self.stop = Some(StopReason::Timeout);
            self.child.close_input();
            return Ok(Some(BackendEvent::TimedOut {
                termination_error: self.child.terminate().err(),
            }));
        }

        if !self.reader_closed {
            let event = match self
                .reader
                .as_ref()
                .expect("active reader")
                .recv_timeout(Duration::ZERO)
            {
                Ok(event) => Some(event),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => {
                    self.reader_closed = true;
                    self.stop.get_or_insert(StopReason::Error);
                    self.child.close_input();
                    return Err(io::Error::other(
                        "Backend control reader stopped unexpectedly",
                    ));
                }
            };
            if let Some(event) = event {
                match event {
                    ControlEvent::Message(message) => {
                        if self.stop.is_some() || self.exit.is_some() {
                            if self.stop.is_none()
                                && !self.handshake.is_ready()
                                && matches!(message, BackendControl::StartupFailure { .. })
                            {
                                return Ok(Some(BackendEvent::Failure(message)));
                            }
                            return Ok(None);
                        }
                        if matches!(message, BackendControl::Ready { .. })
                            && self.handshake.expects_ready()
                        {
                            if self.child.try_wait()?.is_some() {
                                return Ok(None);
                            }
                            self.child.discard_startup_tail()?;
                        }
                        let action = match self.handshake.accept(message) {
                            Ok(action) => action,
                            Err(error) => {
                                self.stop = Some(StopReason::Error);
                                self.child.close_input();
                                return Err(error);
                            }
                        };
                        return match action {
                            HandshakeAction::SendStart => {
                                let sent = self.child.send(&ParentControl::Start {
                                    data_root: &self.launch.data_root,
                                    run_directory: &self.launch.run_directory,
                                    run_id: &self.launch.run_id,
                                    sounds_directory: &self.launch.sounds_directory,
                                    frontend_directory: &self.launch.frontend_directory,
                                    app_version: &self.launch.app_version,
                                });
                                if let Err(error) = sent {
                                    self.stop = Some(StopReason::Error);
                                    self.child.close_input();
                                    return Err(error);
                                }
                                Ok(None)
                            }
                            HandshakeAction::SetLogLevel(debug) => {
                                Ok(Some(BackendEvent::LogLevel(debug)))
                            }
                            HandshakeAction::Ready(endpoint) => {
                                Ok(Some(BackendEvent::Ready(endpoint)))
                            }
                            HandshakeAction::LocalNetworkStatus(active, error) => {
                                Ok(Some(BackendEvent::LocalNetworkStatus(active, error)))
                            }
                            HandshakeAction::ConversationFeedbackEnabled => {
                                Ok(Some(BackendEvent::ConversationFeedbackEnabled))
                            }
                            HandshakeAction::ConversationFeedback(feedback) => {
                                Ok(Some(BackendEvent::ConversationFeedback(feedback)))
                            }
                            HandshakeAction::ConversationSessionName(session_id, name) => Ok(Some(
                                BackendEvent::ConversationSessionName(session_id, name),
                            )),
                            HandshakeAction::QuitState(session) => {
                                Ok(Some(BackendEvent::QuitState(session)))
                            }
                            HandshakeAction::QuitCanceled => Ok(Some(BackendEvent::QuitCanceled)),
                            HandshakeAction::SessionDeletionBegun(id, result) => {
                                Ok(Some(BackendEvent::SessionDeletionBegun(id, result)))
                            }
                            HandshakeAction::SessionDeletionFinished(id, result) => {
                                Ok(Some(BackendEvent::SessionDeletionFinished(id, result)))
                            }
                            HandshakeAction::Failure(failure) => {
                                Ok(Some(BackendEvent::Failure(failure)))
                            }
                        };
                    }
                    ControlEvent::Closed => {
                        self.reader_closed = true;
                        if self.exit.is_none()
                            && self.stop.is_none()
                            && !self.handshake.has_failed()
                        {
                            self.stop = Some(StopReason::Error);
                            self.child.close_input();
                            return Err(io::Error::other(
                                "Backend control pipe closed unexpectedly",
                            ));
                        }
                    }
                    ControlEvent::Failed { error, connected } => {
                        self.reader_closed = true;
                        if self.stop.is_none()
                            && !self.handshake.has_failed()
                            && (self.exit.is_none() || connected)
                        {
                            self.stop = Some(StopReason::Error);
                            self.child.close_input();
                            return Err(error);
                        }
                    }
                }
            }
        }

        if self.reader_closed
            && let Some(status) = self.exit
        {
            self.reader.take().expect("active reader").finish()?;
            let stderr_tail = self.child.collect_output()?;
            return Ok(Some(BackendEvent::Exited {
                status,
                stderr_tail,
                forced: self.stop == Some(StopReason::Timeout),
            }));
        }
        Ok(None)
    }

    /// Requests conversation feedback after the backend becomes ready.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is stopping, feedback cannot be enabled,
    /// or the request cannot be sent.
    pub fn enable_conversation_feedback(&mut self) -> io::Result<()> {
        if !self.can_request_shutdown() {
            return Err(io::Error::other("Backend is stopping"));
        }
        self.handshake.request_feedback()?;
        if let Err(error) = self.child.send(&ParentControl::EnableConversationFeedback) {
            self.stop_after_error();
            return Err(error);
        }
        Ok(())
    }

    /// Requests the state needed for a quit decision.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is not ready or the request cannot be sent.
    pub fn prepare_quit(&mut self) -> io::Result<()> {
        if !self.can_request_shutdown() || !self.handshake.is_ready() {
            return Err(io::Error::other("Backend is not ready to check Quit"));
        }
        self.child.send(&ParentControl::PrepareQuit)
    }

    /// Requests cancellation of quit preparation.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is not ready or the request cannot be sent.
    pub fn cancel_quit(&mut self) -> io::Result<()> {
        if !self.can_request_shutdown() || !self.handshake.is_ready() {
            return Err(io::Error::other("Backend is not ready to cancel Quit"));
        }
        self.child.send(&ParentControl::CancelQuit)
    }

    /// Requests a session deletion reservation.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is not ready or the request cannot be sent.
    pub fn begin_session_deletion(
        &mut self,
        request_id: &str,
        cwd: &str,
        session_file: &str,
        session_id: &str,
        token: Option<&str>,
    ) -> io::Result<()> {
        if !self.can_request_shutdown() || !self.handshake.is_ready() {
            return Err(io::Error::other("Backend is not ready to prepare deletion"));
        }
        self.child.send(&ParentControl::BeginSessionDeletion {
            request_id,
            cwd,
            session_file,
            session_id,
            token,
        })
    }

    /// Requests completion of a session deletion reservation.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is not ready or the request cannot be sent.
    #[expect(
        clippy::fn_params_excessive_bools,
        reason = "The public method preserves the control protocol's deleted flag."
    )]
    pub fn finish_session_deletion(
        &mut self,
        request_id: &str,
        token: &str,
        deleted: bool,
    ) -> io::Result<()> {
        if !self.can_request_shutdown() || !self.handshake.is_ready() {
            return Err(io::Error::other("Backend is not ready to finish deletion"));
        }
        self.child.send(&ParentControl::FinishSessionDeletion {
            request_id,
            token,
            deleted,
        })
    }

    /// Sends a graceful shutdown request to the backend.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is already stopping or the request cannot be sent.
    pub fn request_shutdown(&mut self) -> io::Result<()> {
        if !self.can_request_shutdown() {
            return Err(io::Error::other("Backend is already stopping"));
        }
        self.stop = Some(StopReason::Shutdown);
        if let Err(error) = self.child.send(&ParentControl::Shutdown) {
            self.child.close_input();
            return Err(error);
        }
        Ok(())
    }

    /// Terminates the backend if it is still running.
    ///
    /// # Errors
    ///
    /// Returns an error if force quit is unavailable or the child cannot be queried or terminated.
    pub fn force_quit(&mut self) -> io::Result<()> {
        if !self.can_force_quit() {
            return Err(io::Error::other("Backend is already stopping"));
        }
        if self.child.try_wait()?.is_none() {
            self.child.terminate()?;
        }
        self.stop = Some(StopReason::ForceQuit);
        self.child.close_input();
        Ok(())
    }

    /// Closes the backend input after an error if the attempt is still active.
    pub fn stop_after_error(&mut self) {
        if !self.is_finished() && self.stop.is_none() {
            self.stop = Some(StopReason::Error);
            self.child.close_input();
        }
    }

    /// Reports whether the control reader has been collected.
    pub fn is_finished(&self) -> bool {
        self.reader.is_none()
    }

    /// Reports whether the backend can accept a shutdown request.
    pub fn can_request_shutdown(&self) -> bool {
        self.stop.is_none()
            && !self.handshake.has_failed()
            && self.exit.is_none()
            && !self.is_finished()
    }

    /// Reports whether force quit is still available.
    pub fn can_force_quit(&self) -> bool {
        self.stop != Some(StopReason::ForceQuit) && self.exit.is_none() && !self.is_finished()
    }

    /// Reports whether graceful shutdown or force quit was requested.
    pub fn shutdown_requested(&self) -> bool {
        matches!(
            self.stop,
            Some(StopReason::Shutdown | StopReason::ForceQuit)
        )
    }

    /// Reports whether force quit was requested.
    pub fn force_quit_requested(&self) -> bool {
        self.stop == Some(StopReason::ForceQuit)
    }
}
