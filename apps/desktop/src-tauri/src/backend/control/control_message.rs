use std::io;

use serde::{Deserialize, Serialize};

use crate::feedback_coordinator::{ConversationFeedback, FeedbackKind};

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
pub enum BackendControl {
    OwnerHeld {},
    LogLevel {
        debug: bool,
    },
    LocalNetworkStatus {
        active: bool,
        #[serde(default, deserialize_with = "present_string")]
        error: Option<String>,
    },
    ConversationFeedbackEnabled {},
    ConversationFeedback {
        feedback: ConversationFeedback,
    },
    ConversationSessionName {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(default, deserialize_with = "present_string")]
        name: Option<String>,
    },
    QuitState {
        sessions: Vec<QuitSession>,
        #[serde(default)]
        omitted: Option<QuitOmitted>,
        drafts: QuitDraftState,
        #[serde(default, rename = "pendingDeletionShutdown")]
        pending_deletion_shutdown: bool,
        #[serde(default, rename = "connectedFrontends")]
        connected_frontends: u32,
    },
    QuitCanceled {},
    SessionDeletionBegun {
        #[serde(rename = "requestId")]
        request_id: String,
        result: BeginDeletionResult,
    },
    SessionDeletionFinished {
        #[serde(rename = "requestId")]
        request_id: String,
        result: FinishDeletionResult,
    },
    Ready {
        #[serde(rename = "protocolVersion")]
        protocol_version: u8,
        endpoint: String,
    },
    StartupFailure {
        kind: StartupFailureKind,
        message: String,
        #[serde(default, deserialize_with = "present_string")]
        path: Option<String>,
    },
    BackendFailure {
        message: String,
    },
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuitSession {
    pub session_id: String,
    pub cwd: String,
    #[serde(default, deserialize_with = "present_string")]
    pub name: Option<String>,
    #[serde(default)]
    pub queued: bool,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct QuitOmitted {
    pub sessions: u32,
    pub queued: u32,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum QuitDraftState {
    Ready {
        #[serde(rename = "atRisk")]
        at_risk: u32,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, PartialEq)]
pub struct QuitState {
    pub sessions: Vec<QuitSession>,
    pub omitted: Option<QuitOmitted>,
    pub drafts: QuitDraftState,
    pub pending_deletion_shutdown: bool,
    pub connected_frontends: u32,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum BeginDeletionResult {
    Ready { token: String },
    Error { message: String },
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
pub enum FinishDeletionResult {
    Finished {},
    Error { message: String },
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum StartupFailureKind {
    InvalidSettings,
    SettingsIo,
    Logging,
    Listener,
    Control,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ParentControl<'a> {
    Start {
        #[serde(rename = "dataRoot")]
        data_root: &'a str,
        #[serde(rename = "runDirectory")]
        run_directory: &'a str,
        #[serde(rename = "runId")]
        run_id: &'a str,
        #[serde(rename = "soundsDirectory")]
        sounds_directory: &'a str,
        #[serde(rename = "frontendDirectory")]
        frontend_directory: &'a str,
        #[serde(rename = "appVersion")]
        app_version: &'a str,
    },
    PrepareQuit,
    CancelQuit,
    EnableConversationFeedback,
    BeginSessionDeletion {
        #[serde(rename = "requestId")]
        request_id: &'a str,
        cwd: &'a str,
        #[serde(rename = "sessionFile")]
        session_file: &'a str,
        #[serde(rename = "sessionId")]
        session_id: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        token: Option<&'a str>,
    },
    FinishSessionDeletion {
        #[serde(rename = "requestId")]
        request_id: &'a str,
        token: &'a str,
        deleted: bool,
    },
    Shutdown,
}

impl BackendControl {
    pub fn parse(bytes: &[u8]) -> io::Result<Self> {
        let message: Self = serde_json::from_slice(bytes)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        let valid = match &message {
            Self::OwnerHeld {} => true,
            Self::LogLevel { .. } => true,
            Self::LocalNetworkStatus { error, .. } => {
                error.as_ref().is_none_or(|message| !message.is_empty())
            }
            Self::ConversationFeedbackEnabled {} => true,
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
                        QuitDraftState::Ready { .. } => true,
                        QuitDraftState::Error { message } => !message.is_empty(),
                    }
            }
            Self::QuitCanceled {} => true,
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
