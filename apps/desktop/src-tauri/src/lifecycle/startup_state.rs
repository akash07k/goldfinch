use std::{
    io,
    time::{Duration, Instant},
};

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StartupPhase {
    Starting,
    Error,
    Ready,
    Stopping,
    ShutdownError,
    Stopped,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupSnapshot {
    pub phase: StartupPhase,
    pub message: Option<String>,
    pub warnings: Vec<String>,
    pub endpoint: Option<String>,
    pub retry_allowed: bool,
    pub logs_path: Option<String>,
    pub settings_path: Option<String>,
}

#[derive(Default)]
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

#[derive(Default)]
pub struct StartupState {
    lifecycle: Lifecycle,
    install_after_shutdown: bool,
    message: Option<String>,
    warnings: Vec<String>,
    local_network_warning: Option<String>,
    endpoint: Option<String>,
    logs_path: Option<String>,
    settings_path: Option<String>,
}

impl StartupState {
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

    pub fn begin(&mut self) -> io::Result<()> {
        if !matches!(
            self.lifecycle,
            Lifecycle::Idle | Lifecycle::Failed | Lifecycle::Stopped
        ) {
            return Err(io::Error::other("A backend attempt is still active"));
        }
        self.install_after_shutdown = false;
        self.lifecycle = Lifecycle::Starting;
        self.message = None;
        self.endpoint = None;
        self.local_network_warning = None;
        Ok(())
    }

    pub fn paths(&mut self, logs: Option<String>, settings: Option<String>) {
        self.logs_path = logs;
        self.settings_path = settings;
    }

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
        let preserve_update =
            matches!(self.lifecycle, Lifecycle::ShutdownTimedOut) && self.install_after_shutdown;
        self.start_stopping();
        self.install_after_shutdown = preserve_update;
        Ok(preserve_update)
    }

    pub fn stopping_for_update(&mut self) -> io::Result<()> {
        if !matches!(self.lifecycle, Lifecycle::Ready) {
            return Err(io::Error::other(
                "The backend is not ready to install an update",
            ));
        }
        self.stopping()?;
        self.install_after_shutdown = true;
        Ok(())
    }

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
        self.install_after_shutdown = false;
        self.lifecycle = Lifecycle::Stopping(Instant::now());
        self.message = None;
        self.endpoint = None;
    }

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

    pub fn shutdown_failed(&mut self, message: String) -> bool {
        if !matches!(
            self.lifecycle,
            Lifecycle::Stopping(_)
                | Lifecycle::ShutdownTimedOut
                | Lifecycle::ShutdownFailedWhileActive
        ) {
            return false;
        }
        self.install_after_shutdown = false;
        self.lifecycle = Lifecycle::ShutdownFailedWhileActive;
        self.message = Some(message);
        true
    }

    pub fn cancel_shutdown(&mut self) -> io::Result<()> {
        if !matches!(
            self.lifecycle,
            Lifecycle::ShutdownTimedOut | Lifecycle::ShutdownFailedWhileActive
        ) {
            return Err(io::Error::other("No failed shutdown can be canceled"));
        }
        self.install_after_shutdown = false;
        self.lifecycle = Lifecycle::FailedWhileActive;
        self.message = Some(
            "Quit canceled. Waiting for the backend to exit before restart is available.".into(),
        );
        Ok(())
    }

    pub fn fail(&mut self, message: String) {
        self.install_after_shutdown = false;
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

    pub fn warn(&mut self, message: String) {
        if !self.warnings.contains(&message) {
            self.warnings.push(message);
        }
    }

    pub fn set_local_network_status(&mut self, active: bool, error: Option<String>) {
        self.local_network_warning = match (active, error) {
            (true, Some(error)) => Some(format!("Local network access is enabled. {error}")),
            (true, None) => Some("Local network access is enabled.".into()),
            (false, Some(error)) => Some(format!("Local network access error: {error}")),
            (false, None) => None,
        };
    }

    pub fn clear_warning(&mut self, message: &str) {
        self.warnings.retain(|warning| warning != message);
    }

    pub fn clear_native_speech_warnings(&mut self) {
        self.warnings.retain(|warning| {
            warning != "No supported screen reader is available."
                && !warning.starts_with("Native speech failed: ")
        });
    }

    pub fn finish(&mut self) {
        self.local_network_warning = None;
        self.install_after_shutdown = false;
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
        self.lifecycle = Lifecycle::Failed;
    }

    pub fn finish_shutdown(&mut self) {
        self.local_network_warning = None;
        self.lifecycle = Lifecycle::Stopped;
        self.message = None;
        self.endpoint = None;
    }

    pub fn shutdown_can_finish(&self) -> bool {
        matches!(
            self.lifecycle,
            Lifecycle::Stopping(_) | Lifecycle::ShutdownTimedOut
        )
    }

    pub fn take_update_after_shutdown(&mut self) -> bool {
        if !matches!(self.lifecycle, Lifecycle::Stopped) {
            return false;
        }
        std::mem::take(&mut self.install_after_shutdown)
    }
}
