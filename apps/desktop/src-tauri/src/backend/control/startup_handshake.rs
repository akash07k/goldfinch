use std::io;

use crate::control_message::{
    BackendControl, BeginDeletionResult, FeedbackMute, FinishDeletionResult, QuitState,
};
use crate::feedback_coordinator::ConversationFeedback;

#[derive(Debug, Default, PartialEq)]
enum Phase {
    #[default]
    WaitingForOwner,
    Starting,
    Ready,
    Failed,
}

/// Action produced by a valid backend control message.
#[derive(Debug, PartialEq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
pub enum HandshakeAction {
    /// Send the start request after the backend acquires ownership.
    SendStart,
    /// Apply the backend's debug logging setting.
    SetLogLevel(bool),
    /// Publish the backend endpoint after startup completes.
    Ready(String),
    /// Update local network listener status and any error.
    LocalNetworkStatus(bool, Option<String>),
    /// Acknowledge that conversation feedback is enabled.
    ConversationFeedbackEnabled(FeedbackMute),
    /// Deliver conversation feedback.
    ConversationFeedback(ConversationFeedback),
    /// Update a conversation session's optional display name.
    ConversationSessionName(String, Option<String>),
    /// Handle the backend's quit state.
    QuitState(QuitState),
    /// Handle cancellation of backend quit preparation.
    QuitCanceled,
    /// Handle the result of reserving a session deletion.
    SessionDeletionBegun(String, BeginDeletionResult),
    /// Handle the result of finishing a session deletion.
    SessionDeletionFinished(String, FinishDeletionResult),
    /// Report a backend startup or operational failure.
    Failure(BackendControl),
}

/// Tracks control message ordering through backend startup and readiness.
#[derive(Debug, Default)]
pub struct StartupHandshake {
    phase: Phase,
    received_log_level: bool,
    feedback_requested: bool,
    feedback_enabled: bool,
}

impl StartupHandshake {
    pub(crate) fn stage(&self) -> &'static str {
        if self.phase == Phase::WaitingForOwner {
            "waiting for owner"
        } else if self.phase == Phase::Starting && !self.received_log_level {
            "starting after owner"
        } else if self.phase == Phase::Starting {
            "waiting for readiness"
        } else if self.feedback_requested {
            "waiting for conversation feedback"
        } else {
            "ready"
        }
    }

    /// Reports whether a readiness message is currently expected.
    pub fn expects_ready(&self) -> bool {
        self.phase == Phase::Starting && self.received_log_level
    }

    /// Reports whether the backend has completed startup.
    pub fn is_ready(&self) -> bool {
        self.phase == Phase::Ready
    }

    /// Reports whether startup failed.
    pub fn has_failed(&self) -> bool {
        self.phase == Phase::Failed
    }

    /// Reports whether a feedback-enable acknowledgment is pending.
    pub fn feedback_pending(&self) -> bool {
        self.feedback_requested
    }

    /// Records a request to enable conversation feedback.
    ///
    /// # Errors
    ///
    /// Returns an error if the backend is not ready or feedback was already requested or enabled.
    pub fn request_feedback(&mut self) -> io::Result<()> {
        if self.phase != Phase::Ready || self.feedback_requested || self.feedback_enabled {
            return Err(io::Error::other("Backend feedback cannot be enabled"));
        }
        self.feedback_requested = true;
        Ok(())
    }

    /// Accepts a control message and advances the handshake when appropriate.
    ///
    /// # Errors
    ///
    /// Returns an error when the message is out of sequence.
    pub fn accept(&mut self, message: BackendControl) -> io::Result<HandshakeAction> {
        match message {
            BackendControl::OwnerHeld {} if self.phase == Phase::WaitingForOwner => {
                self.phase = Phase::Starting;
                Ok(HandshakeAction::SendStart)
            }
            BackendControl::LogLevel { debug }
                if matches!(self.phase, Phase::Starting | Phase::Ready) =>
            {
                self.received_log_level = true;
                Ok(HandshakeAction::SetLogLevel(debug))
            }
            BackendControl::Ready { endpoint, .. } if self.expects_ready() => {
                self.phase = Phase::Ready;
                Ok(HandshakeAction::Ready(endpoint))
            }
            BackendControl::LocalNetworkStatus { active, error } if self.phase == Phase::Ready => {
                Ok(HandshakeAction::LocalNetworkStatus(active, error))
            }
            BackendControl::ConversationFeedbackEnabled {
                sound_muted,
                progress_speech_muted,
            } if self.phase == Phase::Ready && self.feedback_requested => {
                self.feedback_requested = false;
                self.feedback_enabled = true;
                Ok(HandshakeAction::ConversationFeedbackEnabled(FeedbackMute {
                    sound: sound_muted,
                    progress_speech: progress_speech_muted,
                }))
            }
            BackendControl::ConversationFeedback { feedback } if self.phase == Phase::Ready => {
                Ok(HandshakeAction::ConversationFeedback(feedback))
            }
            BackendControl::ConversationSessionName { session_id, name }
                if self.phase == Phase::Ready =>
            {
                Ok(HandshakeAction::ConversationSessionName(session_id, name))
            }
            BackendControl::QuitState {
                sessions,
                omitted,
                drafts,
                pending_deletion_shutdown,
                connected_frontends,
            } if self.phase == Phase::Ready => Ok(HandshakeAction::QuitState(QuitState {
                sessions,
                omitted,
                drafts,
                pending_deletion_shutdown,
                connected_frontends,
            })),
            BackendControl::QuitCanceled {} if self.phase == Phase::Ready => {
                Ok(HandshakeAction::QuitCanceled)
            }
            BackendControl::SessionDeletionBegun { request_id, result }
                if self.phase == Phase::Ready =>
            {
                Ok(HandshakeAction::SessionDeletionBegun(request_id, result))
            }
            BackendControl::SessionDeletionFinished { request_id, result }
                if self.phase == Phase::Ready =>
            {
                Ok(HandshakeAction::SessionDeletionFinished(request_id, result))
            }
            failure @ BackendControl::StartupFailure { .. }
                if matches!(self.phase, Phase::WaitingForOwner | Phase::Starting) =>
            {
                self.phase = Phase::Failed;
                Ok(HandshakeAction::Failure(failure))
            }
            failure @ BackendControl::BackendFailure { .. }
                if matches!(self.phase, Phase::Starting | Phase::Ready) =>
            {
                Ok(HandshakeAction::Failure(failure))
            }
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Backend control message is out of sequence",
            )),
        }
    }
}
