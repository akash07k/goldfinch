use std::{
    io,
    time::{Duration, Instant},
};

use serde::Serialize;

const QUIT_CANCELED: &str =
    "Quit canceled. Waiting for the backend to exit before restart is available.";

/// Phase exposed to the desktop frontend for a backend attempt.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(rename_all = "kebab-case")]
pub enum StartupPhase {
    /// The backend is starting or has not yet been started.
    Starting,
    /// The backend attempt failed.
    Error,
    /// The backend is ready.
    Ready,
    /// Backend shutdown is in progress.
    Stopping,
    /// Backend shutdown failed or timed out.
    ShutdownError,
    /// Backend shutdown completed.
    Stopped,
}

/// Frontend-visible snapshot of the backend lifecycle.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupSnapshot {
    /// Current lifecycle phase.
    pub phase: StartupPhase,
    /// Current status or error message, if present.
    pub message: Option<String>,
    /// Active nonfatal warnings.
    pub warnings: Vec<String>,
    /// Backend endpoint when available.
    pub endpoint: Option<String>,
    /// Whether a new backend attempt may be started.
    pub retry_allowed: bool,
    /// Current logs path, if known.
    pub logs_path: Option<String>,
    /// Current settings path, if known.
    pub settings_path: Option<String>,
}

#[derive(Debug, Default)]
enum Lifecycle {
    #[default]
    Idle,
    Starting,
    Ready,
    Stopping(Instant),
    ShutdownTimedOut,
    ShutdownFailedWhileActive,
    FailedWhileActive,
    Failed,
    Stopped,
}

/// Mutable state for a backend attempt and its shutdown.
#[derive(Debug, Default)]
pub struct StartupState {
    lifecycle: Lifecycle,
    action_after_shutdown: bool,
    message: Option<String>,
    warnings: Vec<String>,
    local_network_warning: Option<String>,
    endpoint: Option<String>,
    logs_path: Option<String>,
    settings_path: Option<String>,
}

impl StartupState {
    /// Returns the current frontend-visible state and warnings.
    pub fn snapshot(&self) -> StartupSnapshot {
        let phase = match self.lifecycle {
            Lifecycle::Idle | Lifecycle::Starting => StartupPhase::Starting,
            Lifecycle::Ready => StartupPhase::Ready,
            Lifecycle::Stopping(_) => StartupPhase::Stopping,
            Lifecycle::ShutdownTimedOut | Lifecycle::ShutdownFailedWhileActive => {
                StartupPhase::ShutdownError
            }
            Lifecycle::FailedWhileActive | Lifecycle::Failed => StartupPhase::Error,
            Lifecycle::Stopped => StartupPhase::Stopped,
        };
        let mut warnings = self.warnings.clone();
        if let Some(warning) = &self.local_network_warning {
            warnings.push(warning.clone());
        }
        StartupSnapshot {
            phase,
            message: if matches!(
                self.lifecycle,
                Lifecycle::Idle | Lifecycle::Starting | Lifecycle::Ready
            ) && !warnings.is_empty()
            {
                Some(warnings.join("\n"))
            } else {
                self.message.clone()
            },
            warnings,
            endpoint: self.endpoint.clone(),
            retry_allowed: matches!(self.lifecycle, Lifecycle::Failed),
            logs_path: self.logs_path.clone(),
            settings_path: self.settings_path.clone(),
        }
    }

    /// Begins a new backend attempt after any previous attempt has finished.
    ///
    /// # Errors
    ///
    /// Returns an error if another attempt is still active.
    pub fn begin(&mut self) -> io::Result<()> {
        if !matches!(
            self.lifecycle,
            Lifecycle::Idle | Lifecycle::Failed | Lifecycle::Stopped
        ) {
            return Err(io::Error::other("A backend attempt is still active"));
        }
        self.action_after_shutdown = false;
        self.lifecycle = Lifecycle::Starting;
        self.message = None;
        self.endpoint = None;
        self.local_network_warning = None;
        Ok(())
    }

    /// Updates the paths displayed to the frontend.
    pub fn paths(&mut self, logs: Option<String>, settings: Option<String>) {
        self.logs_path = logs;
        self.settings_path = settings;
    }

    /// Marks a starting backend ready, unless shutdown has already begun.
    ///
    /// # Errors
    ///
    /// Returns an error if readiness arrives outside an active startup.
    pub fn ready(&mut self, endpoint: String) -> io::Result<()> {
        if matches!(self.lifecycle, Lifecycle::Stopping(_)) {
            return Ok(());
        }
        if !matches!(self.lifecycle, Lifecycle::Starting) {
            return Err(io::Error::other(
                "Readiness arrived for an inactive attempt",
            ));
        }
        self.lifecycle = Lifecycle::Ready;
        self.endpoint = Some(endpoint);
        Ok(())
    }

    /// Begins or retries shutdown and reports whether a pending action is preserved.
    ///
    /// # Errors
    ///
    /// Returns an error if no backend attempt can be stopped.
    pub fn stopping(&mut self) -> io::Result<bool> {
        if !matches!(
            self.lifecycle,
            Lifecycle::Starting
                | Lifecycle::Ready
                | Lifecycle::ShutdownTimedOut
                | Lifecycle::ShutdownFailedWhileActive
        ) {
            return Err(io::Error::other("No backend attempt can be stopped"));
        }
        let preserve_action = matches!(
            self.lifecycle,
            Lifecycle::ShutdownTimedOut | Lifecycle::ShutdownFailedWhileActive
        ) && self.action_after_shutdown;
        self.start_stopping();
        self.action_after_shutdown = preserve_action;
        Ok(preserve_action)
    }

    /// Begins shutdown in preparation for installing an update.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is not ready to install an update.
    pub fn stopping_for_update(&mut self) -> io::Result<()> {
        if !matches!(self.lifecycle, Lifecycle::Ready) {
            return Err(io::Error::other(
                "The backend is not ready to install an update",
            ));
        }
        self.stopping()?;
        self.action_after_shutdown = true;
        Ok(())
    }

    /// Begins forced shutdown after a failed cleanup.
    ///
    /// # Errors
    ///
    /// Returns an error if cleanup has not failed.
    pub fn force_stopping(&mut self) -> io::Result<()> {
        if !matches!(
            self.lifecycle,
            Lifecycle::ShutdownTimedOut
                | Lifecycle::ShutdownFailedWhileActive
                | Lifecycle::FailedWhileActive
        ) {
            return Err(io::Error::other("The backend is not in failed cleanup."));
        }
        self.start_stopping();
        Ok(())
    }

    fn start_stopping(&mut self) {
        self.action_after_shutdown = false;
        self.lifecycle = Lifecycle::Stopping(Instant::now());
        self.message = None;
        self.endpoint = None;
    }

    /// Records a shutdown timeout once its elapsed time reaches `timeout`.
    ///
    /// Returns whether the state changed.
    pub fn shutdown_timed_out(&mut self, timeout: Duration) -> bool {
        if !matches!(self.lifecycle, Lifecycle::Stopping(since) if since.elapsed() >= timeout) {
            return false;
        }
        self.lifecycle = Lifecycle::ShutdownTimedOut;
        self.message = Some(
            "The backend is still shutting down. Retry Quit to wait longer, cancel Quit, or choose Force quit.".into(),
        );
        true
    }

    /// Records a shutdown failure while the backend is stopping.
    ///
    /// Returns whether the state changed.
    pub fn shutdown_failed(&mut self, message: String) -> bool {
        if !matches!(
            self.lifecycle,
            Lifecycle::Stopping(_)
                | Lifecycle::ShutdownTimedOut
                | Lifecycle::ShutdownFailedWhileActive
        ) {
            return false;
        }
        self.lifecycle = Lifecycle::ShutdownFailedWhileActive;
        self.message = Some(message);
        true
    }

    /// Cancels a failed shutdown while waiting for the backend to exit.
    ///
    /// # Errors
    ///
    /// Returns an error if no failed shutdown can be canceled.
    pub fn cancel_shutdown(&mut self) -> io::Result<()> {
        if !matches!(
            self.lifecycle,
            Lifecycle::ShutdownTimedOut | Lifecycle::ShutdownFailedWhileActive
        ) {
            return Err(io::Error::other("No failed shutdown can be canceled"));
        }
        self.action_after_shutdown = false;
        self.lifecycle = Lifecycle::FailedWhileActive;
        self.message = Some(QUIT_CANCELED.into());
        Ok(())
    }

    /// Records a backend failure and clears its endpoint.
    pub fn fail(&mut self, message: String) {
        self.action_after_shutdown = false;
        self.lifecycle = match self.lifecycle {
            Lifecycle::Starting
            | Lifecycle::Ready
            | Lifecycle::Stopping(_)
            | Lifecycle::ShutdownTimedOut
            | Lifecycle::ShutdownFailedWhileActive
            | Lifecycle::FailedWhileActive => Lifecycle::FailedWhileActive,
            Lifecycle::Idle | Lifecycle::Failed | Lifecycle::Stopped => Lifecycle::Failed,
        };
        self.message = Some(message);
        self.endpoint = None;
    }

    /// Adds a nonfatal warning unless it is already present.
    pub fn warn(&mut self, message: String) {
        if !self.warnings.contains(&message) {
            self.warnings.push(message);
        }
    }

    /// Updates the warning describing local network access and any error.
    #[expect(
        clippy::fn_params_excessive_bools,
        reason = "The public method mirrors the backend control message's active field."
    )]
    pub fn set_local_network_status(&mut self, active: bool, error: Option<String>) {
        self.local_network_warning = match (active, error) {
            (true, Some(error)) => Some(format!("Local network access is enabled. {error}")),
            (true, None) => Some("Local network access is enabled.".into()),
            (false, Some(error)) => Some(format!("Local network access error: {error}")),
            (false, None) => None,
        };
    }

    /// Removes warnings matching the given message.
    pub fn clear_warning(&mut self, message: &str) {
        self.warnings.retain(|warning| warning != message);
    }

    /// Clears warnings associated with native speech availability or failure.
    pub fn clear_native_speech_warnings(&mut self) {
        self.warnings.retain(|warning| {
            warning != "No supported screen reader is available."
                && !warning.starts_with("Native speech failed: ")
        });
    }

    /// Finishes an attempt that did not complete normal shutdown.
    pub fn finish(&mut self) {
        self.local_network_warning = None;
        self.action_after_shutdown = false;
        if !matches!(
            self.lifecycle,
            Lifecycle::ShutdownTimedOut
                | Lifecycle::ShutdownFailedWhileActive
                | Lifecycle::FailedWhileActive
                | Lifecycle::Failed
        ) {
            self.message = Some("The backend exited unexpectedly.".into());
            self.endpoint = None;
        }
        // The exit this message was waiting for has happened.
        if self.message.as_deref() == Some(QUIT_CANCELED) {
            self.message = Some("The backend has stopped and can be restarted.".into());
        }
        self.lifecycle = Lifecycle::Failed;
    }

    /// Marks normal shutdown complete.
    pub fn finish_shutdown(&mut self) {
        self.local_network_warning = None;
        self.lifecycle = Lifecycle::Stopped;
        self.message = None;
        self.endpoint = None;
    }

    /// Reports whether a pending shutdown may finish.
    pub fn shutdown_can_finish(&self) -> bool {
        matches!(
            self.lifecycle,
            Lifecycle::Stopping(_) | Lifecycle::ShutdownTimedOut
        )
    }

    /// Takes the pending action flag after shutdown completes.
    pub fn take_action_after_shutdown(&mut self) -> bool {
        if !matches!(self.lifecycle, Lifecycle::Stopped) {
            return false;
        }
        std::mem::take(&mut self.action_after_shutdown)
    }
}
