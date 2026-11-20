use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FeedbackKind {
    Input,
    Error,
    Completion,
    Stopped,
    Thinking,
    ToolStart,
    ToolFinish,
    Submission,
    Queue,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum SoundOrder {
    SoundFirst,
    Simultaneous,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversationFeedback {
    pub kind: FeedbackKind,
    #[serde(default, deserialize_with = "crate::control_message::present_string")]
    pub session_id: Option<String>,
    #[serde(default, deserialize_with = "crate::control_message::present_string")]
    pub session_label: Option<String>,
    #[serde(default, deserialize_with = "crate::control_message::present_string")]
    pub operation_id: Option<String>,
    pub message: String,
    pub foreground_message: Option<String>,
    pub completion: bool,
    pub speech: bool,
    pub sound: bool,
    pub sound_order: SoundOrder,
    pub sound_theme: String,
}
