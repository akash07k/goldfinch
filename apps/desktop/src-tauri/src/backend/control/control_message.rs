use std::io;

use serde::{Deserialize, Serialize};

use crate::feedback_coordinator::{ConversationFeedback, FeedbackKind};

/// Initial native feedback mute preferences.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FeedbackMute {
    /// Whether sounds are muted.
    pub sound: bool,
    /// Whether automatic progress speech is muted.
    pub progress_speech: bool,
}

/// Messages sent by the backend over the control channel.
#[derive(Debug, Deserialize, PartialEq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
pub enum BackendControl {
    /// The backend has acquired its ownership marker.
    OwnerHeld {},
    /// Current native logging level.
    LogLevel {
        /// Whether debug logging is enabled.
        debug: bool,
    },
    /// Local network listener status.
    LocalNetworkStatus {
        /// Whether local network access is enabled.
        active: bool,
        /// Listener error, when present.
        #[serde(default, deserialize_with = "present_string")]
        error: Option<String>,
    },
    /// Conversation feedback has been enabled.
    ConversationFeedbackEnabled {
        /// Initial sound mute preference.
        #[serde(rename = "soundMuted")]
        sound_muted: bool,
        /// Initial progress speech mute preference.
        #[serde(rename = "progressSpeechMuted")]
        progress_speech_muted: bool,
    },
    /// Feedback associated with a conversation or provider operation.
    ConversationFeedback {
        /// Feedback to deliver.
        feedback: ConversationFeedback,
    },
    /// Updated display name for a conversation session.
    ConversationSessionName {
        /// Session whose display name changed.
        #[serde(rename = "sessionId")]
        session_id: String,
        /// Current name, or absence if the name was removed.
        #[serde(default, deserialize_with = "present_string")]
        name: Option<String>,
    },
    /// Backend state gathered for a quit decision.
    QuitState {
        /// Sessions included in the decision.
        sessions: Vec<QuitSession>,
        /// Counts omitted from the session list, if any.
        #[serde(default)]
        omitted: Option<QuitOmitted>,
        /// Status of the backend draft and history check.
        drafts: QuitDraftState,
        /// Whether shutdown is waiting for session deletion.
        #[serde(default, rename = "pendingDeletionShutdown")]
        pending_deletion_shutdown: bool,
        /// Number of connected frontends.
        #[serde(default, rename = "connectedFrontends")]
        connected_frontends: u32,
    },
    /// The backend canceled its quit preparation.
    QuitCanceled {},
    /// Result of a request to begin session deletion.
    SessionDeletionBegun {
        /// Identifier supplied with the request.
        #[serde(rename = "requestId")]
        request_id: String,
        /// Reservation token or failure.
        result: BeginDeletionResult,
    },
    /// Result of a request to finish session deletion.
    SessionDeletionFinished {
        /// Identifier supplied with the request.
        #[serde(rename = "requestId")]
        request_id: String,
        /// Completion status or failure.
        result: FinishDeletionResult,
    },
    /// The backend is ready to accept connections.
    Ready {
        /// Version of the control protocol.
        #[serde(rename = "protocolVersion")]
        protocol_version: u8,
        /// Local HTTP endpoint.
        endpoint: String,
    },
    /// Startup failed before the backend became ready.
    StartupFailure {
        /// Category of the startup failure.
        kind: StartupFailureKind,
        /// Description of the failure.
        message: String,
        /// Related path, if provided.
        #[serde(default, deserialize_with = "present_string")]
        path: Option<String>,
    },
    /// An error occurred while the backend was active.
    BackendFailure {
        /// Description of the failure.
        message: String,
    },
}

/// One active session reported for a quit decision.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuitSession {
    /// Session identifier.
    pub session_id: String,
    /// Working directory associated with the session.
    pub cwd: String,
    /// Session display name, if present.
    #[serde(default, deserialize_with = "present_string")]
    pub name: Option<String>,
    /// Whether the session has queued work.
    #[serde(default)]
    pub queued: bool,
}

/// Counts of sessions omitted from a quit decision.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct QuitOmitted {
    /// Total number of omitted sessions.
    pub sessions: u32,
    /// Number of omitted sessions with queued work.
    pub queued: u32,
}

/// Status of unsaved drafts during quit preparation.
#[derive(Debug, Deserialize, PartialEq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum QuitDraftState {
    /// Draft information is available.
    Ready {},
    /// Draft status could not be determined.
    Error {
        /// Description of the error.
        message: String,
    },
}

/// Validated backend state for a quit decision.
#[derive(Debug, PartialEq)]
pub struct QuitState {
    /// Sessions included in the decision.
    pub sessions: Vec<QuitSession>,
    /// Counts omitted from the session list, if any.
    pub omitted: Option<QuitOmitted>,
    /// Draft status.
    pub drafts: QuitDraftState,
    /// Whether shutdown is waiting for a deletion operation.
    pub pending_deletion_shutdown: bool,
    /// Number of connected frontends.
    pub connected_frontends: u32,
}

/// Result of reserving a session deletion.
#[derive(Debug, Deserialize, PartialEq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum BeginDeletionResult {
    /// Deletion was reserved.
    Ready {
        /// Token used to finish the reservation.
        token: String,
    },
    /// The reservation failed.
    Error {
        /// Description of the failure.
        message: String,
    },
}

/// Result of finishing a session deletion.
#[derive(Debug, Deserialize, PartialEq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum FinishDeletionResult {
    /// The deletion reservation was finished.
    Finished {},
    /// Finishing the reservation failed.
    Error {
        /// Description of the failure.
        message: String,
    },
}

/// Category of a backend startup failure.
#[derive(Debug, Deserialize, PartialEq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(rename_all = "kebab-case")]
pub enum StartupFailureKind {
    /// Settings are invalid.
    InvalidSettings,
    /// Settings could not be read or written.
    SettingsIo,
    /// Logging could not be initialized.
    Logging,
    /// The backend listener could not start.
    Listener,
    /// The control channel failed.
    Control,
}

/// Messages sent by the desktop parent to the backend.
#[derive(Debug, Serialize)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ParentControl<'a> {
    /// Start the backend with the supplied paths and version.
    Start {
        /// Application data root.
        #[serde(rename = "dataRoot")]
        data_root: &'a str,
        /// Directory for logs from this run.
        #[serde(rename = "runDirectory")]
        run_directory: &'a str,
        /// Identifier for this run.
        #[serde(rename = "runId")]
        run_id: &'a str,
        /// Directory containing bundled sounds.
        #[serde(rename = "soundsDirectory")]
        sounds_directory: &'a str,
        /// Directory containing the frontend.
        #[serde(rename = "frontendDirectory")]
        frontend_directory: &'a str,
        /// Application version.
        #[serde(rename = "appVersion")]
        app_version: &'a str,
    },
    /// Gather state needed for a quit decision.
    PrepareQuit,
    /// Cancel quit preparation.
    CancelQuit,
    /// Enable delivery of conversation feedback.
    EnableConversationFeedback,
    /// Reserve a session deletion.
    BeginSessionDeletion {
        /// Identifier for the request.
        #[serde(rename = "requestId")]
        request_id: &'a str,
        /// Session working directory.
        cwd: &'a str,
        /// Session file to delete.
        #[serde(rename = "sessionFile")]
        session_file: &'a str,
        /// Session identifier.
        #[serde(rename = "sessionId")]
        session_id: &'a str,
        /// Existing reservation token, if supplied.
        #[serde(skip_serializing_if = "Option::is_none")]
        token: Option<&'a str>,
    },
    /// Complete a session deletion reservation.
    FinishSessionDeletion {
        /// Identifier for the request.
        #[serde(rename = "requestId")]
        request_id: &'a str,
        /// Reservation token.
        token: &'a str,
        /// Whether the session file was deleted.
        deleted: bool,
    },
    /// Shut down the backend.
    Shutdown,
}

impl BackendControl {
    /// Parses and validates a backend control message.
    ///
    /// # Errors
    ///
    /// Returns an error if the JSON is invalid or its fields violate the protocol.
    pub fn parse(bytes: &[u8]) -> io::Result<Self> {
        let message: Self = serde_json::from_slice(bytes)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let valid = match &message {
            Self::OwnerHeld {}
            | Self::LogLevel { .. }
            | Self::ConversationFeedbackEnabled { .. }
            | Self::QuitCanceled {} => true,
            Self::LocalNetworkStatus { error, .. } => {
                error.as_ref().is_none_or(|message| !message.is_empty())
            }
            Self::ConversationFeedback { feedback } => {
                feedback.session_id.as_ref().is_none_or(|id| !id.is_empty())
                    && feedback
                        .session_label
                        .as_deref()
                        .is_none_or(|s| !s.is_empty())
                    && (feedback.session_label.is_none() || feedback.session_id.is_some())
                    && feedback
                        .operation_id
                        .as_ref()
                        .is_none_or(|id| !id.is_empty())
                    && (feedback.session_id.is_some() != feedback.operation_id.is_some())
                    && (feedback.session_id.is_some()
                        || (matches!(
                            feedback.kind,
                            FeedbackKind::Error | FeedbackKind::Completion
                        ) && feedback.foreground_message.is_none()))
                    && !feedback.message.is_empty()
            }
            Self::ConversationSessionName { session_id, name } => {
                !session_id.is_empty() && name.as_ref().is_none_or(|value| !value.is_empty())
            }
            Self::QuitState {
                sessions,
                omitted,
                drafts,
                ..
            } => {
                sessions.iter().all(|value| {
                    !value.session_id.is_empty()
                        && !value.cwd.is_empty()
                        && value.name.as_ref().is_none_or(|name| !name.is_empty())
                }) && omitted
                    .as_ref()
                    .is_none_or(|value| value.sessions > 0 && value.queued <= value.sessions)
                    && match drafts {
                        QuitDraftState::Ready {} => true,
                        QuitDraftState::Error { message } => !message.is_empty(),
                    }
            }
            Self::SessionDeletionBegun { request_id, result } => {
                !request_id.is_empty()
                    && match result {
                        BeginDeletionResult::Ready { token } => !token.is_empty(),
                        BeginDeletionResult::Error { message } => !message.is_empty(),
                    }
            }
            Self::SessionDeletionFinished { request_id, result } => {
                !request_id.is_empty()
                    && match result {
                        FinishDeletionResult::Finished {} => true,
                        FinishDeletionResult::Error { message } => !message.is_empty(),
                    }
            }
            Self::Ready {
                protocol_version,
                endpoint,
            } => *protocol_version == 1 && valid_endpoint(endpoint),
            Self::StartupFailure { message, path, .. } => {
                !message.is_empty() && path.as_ref().is_none_or(|value| !value.is_empty())
            }
            Self::BackendFailure { message } => !message.is_empty(),
        };
        if valid {
            Ok(message)
        } else {
            Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid backend control message",
            ))
        }
    }
}

pub(crate) fn present_string<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

fn valid_endpoint(endpoint: &str) -> bool {
    let Some(port) = endpoint.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    if port.is_empty() || port.starts_with('0') || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return false;
    }
    port.parse::<u16>().is_ok_and(|value| value != 0)
}
