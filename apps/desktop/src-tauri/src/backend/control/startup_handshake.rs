use std::io;

use crate::control_message::{
    BackendControl, BeginDeletionResult, FinishDeletionResult, QuitState,
};
use crate::feedback_coordinator::ConversationFeedback;

#[derive(Default, PartialEq)]
enum Phase {
    #[default]
    WaitingForOwner,
    Starting,
    Ready,
    Failed,
}

#[derive(Debug, PartialEq)]
pub enum HandshakeAction {
    SendStart,
    SetLogLevel(bool),
    Ready(String),
    LocalNetworkStatus(bool, Option<String>),
    ConversationFeedbackEnabled,
    ConversationFeedback(ConversationFeedback),
    ConversationSessionName(String, Option<String>),
    QuitState(QuitState),
    QuitCanceled,
    SessionDeletionBegun(String, BeginDeletionResult),
    SessionDeletionFinished(String, FinishDeletionResult),
    Failure(BackendControl),
}

#[derive(Default)]
pub struct StartupHandshake {
    phase: Phase,
    received_log_level: bool,
    feedback_requested: bool,
    feedback_enabled: bool,
}

impl StartupHandshake {
    pub fn expects_ready(&self) -> bool {
        self.phase == Phase::Starting && self.received_log_level
    }

    pub fn is_ready(&self) -> bool {
        self.phase == Phase::Ready
    }

    pub fn has_failed(&self) -> bool {
        self.phase == Phase::Failed
    }

    pub fn feedback_pending(&self) -> bool {
        self.feedback_requested
    }

    pub fn request_feedback(&mut self) -> io::Result<()> {
        if self.phase != Phase::Ready || self.feedback_requested || self.feedback_enabled {
            return Err(io::Error::other("Backend feedback cannot be enabled"));
        }
        self.feedback_requested = true;
        Ok(())
    }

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
            BackendControl::ConversationFeedbackEnabled {}
                if self.phase == Phase::Ready && self.feedback_requested =>
            {
                self.feedback_requested = false;
                self.feedback_enabled = true;
                Ok(HandshakeAction::ConversationFeedbackEnabled)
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
