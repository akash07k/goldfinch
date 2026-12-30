use std::{io, sync::Mutex};

use crate::{
    backend_attempt::BackendAttempt,
    control_message::FeedbackMute,
    feedback_coordinator::ConversationFeedback,
    startup_state::{StartupPhase, StartupState},
};

use super::support::{fail, lock};

pub(super) fn ready(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_endpoint: &mut Option<String>,
    notify_failure: &impl Fn(bool),
    endpoint: String,
) -> io::Result<()> {
    let phase = lock(state)?.snapshot().phase;
    if phase == StartupPhase::Starting {
        if let Err(error) = attempt.enable_conversation_feedback() {
            fail(
                state,
                format!("Cannot enable native feedback: {error}"),
                notify_failure,
            )?;
            attempt.stop_after_error();
        } else {
            *pending_endpoint = Some(endpoint);
        }
    } else {
        let ready = lock(state)?.ready(endpoint);
        if let Err(error) = ready {
            fail(state, error.to_string(), notify_failure)?;
            attempt.stop_after_error();
        }
    }
    Ok(())
}

pub(super) fn enabled(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_endpoint: &mut Option<String>,
    notify_failure: &impl Fn(bool),
    initialize: &impl Fn(FeedbackMute) -> io::Result<()>,
    mute: FeedbackMute,
) -> io::Result<()> {
    if let Err(error) = initialize(mute) {
        fail(
            state,
            format!("Cannot initialize feedback mute: {error}"),
            notify_failure,
        )?;
        attempt.stop_after_error();
        return Ok(());
    }
    if let Some(endpoint) = pending_endpoint.take() {
        let ready = lock(state)?.ready(endpoint);
        if let Err(error) = ready {
            fail(state, error.to_string(), notify_failure)?;
            attempt.stop_after_error();
        }
    } else {
        fail(
            state,
            "Unexpected feedback activation acknowledgment".into(),
            notify_failure,
        )?;
        attempt.stop_after_error();
    }
    Ok(())
}

pub(super) fn deliver(
    state: &Mutex<StartupState>,
    on_feedback: &impl Fn(ConversationFeedback) -> io::Result<()>,
    feedback: ConversationFeedback,
) -> io::Result<()> {
    if let Err(error) = on_feedback(feedback) {
        log::error!("Cannot deliver native feedback: {error}");
        lock(state)?.warn(format!("Cannot deliver native feedback: {error}"));
    }
    Ok(())
}

pub(super) fn session_name(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    notify_failure: &impl Fn(bool),
    on_session_name: &impl Fn(String, Option<String>) -> io::Result<()>,
    session_id: String,
    name: Option<String>,
) -> io::Result<()> {
    if let Err(error) = on_session_name(session_id, name) {
        fail(
            state,
            format!("Cannot update session names: {error}"),
            notify_failure,
        )?;
        attempt.stop_after_error();
    }
    Ok(())
}
