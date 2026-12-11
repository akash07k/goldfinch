use std::{io, sync::Mutex};

use crate::{
    backend_attempt::BackendAttempt, control_message::QuitState, startup_state::StartupState,
};

use super::support::{PendingQuit, fail};

pub(super) fn state_received(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_quit: &mut Option<PendingQuit>,
    notify_failure: &impl Fn(bool),
    session: QuitState,
) -> io::Result<()> {
    if let Some(PendingQuit::Checking { reply, cancel }) = pending_quit.take() {
        let abandoned = reply.send(Ok(session)).is_err();
        if abandoned || cancel.is_some() {
            if let Err(error) = attempt.cancel_quit() {
                if let Some(cancel) = cancel {
                    let _ = cancel.send(Err(error));
                } else {
                    fail(
                        state,
                        format!("Cannot restore conversation admission: {error}"),
                        notify_failure,
                    )?;
                }
            } else {
                *pending_quit = Some(PendingQuit::Canceling(cancel));
            }
        } else {
            *pending_quit = Some(PendingQuit::Prepared);
        }
    } else {
        fail(
            state,
            "Unexpected backend Quit response".into(),
            notify_failure,
        )?;
        attempt.stop_after_error();
    }
    Ok(())
}

pub(super) fn canceled(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_quit: &mut Option<PendingQuit>,
    notify_failure: &impl Fn(bool),
) -> io::Result<()> {
    if let Some(PendingQuit::Canceling(reply)) = pending_quit.take() {
        if let Some(reply) = reply {
            let _ = reply.send(Ok(()));
        }
    } else {
        fail(
            state,
            "Unexpected backend Quit cancellation".into(),
            notify_failure,
        )?;
        attempt.stop_after_error();
    }
    Ok(())
}
