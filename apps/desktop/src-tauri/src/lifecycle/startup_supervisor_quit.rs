use std::{
    io,
    sync::{Mutex, mpsc::Sender},
};

use crate::{
    backend_attempt::BackendAttempt, control_message::QuitState, startup_state::StartupState,
};

use super::support::{PendingDeletion, PendingQuit, fail};

pub(super) fn check(
    attempt: &mut BackendAttempt,
    pending_quit: &mut Option<PendingQuit>,
    pending_deletion: Option<&PendingDeletion>,
    reply: Sender<io::Result<QuitState>>,
) {
    if pending_deletion.is_some() {
        let _ = reply.send(Err(io::Error::other("Session deletion is pending")));
    } else if pending_quit.is_some() {
        let _ = reply.send(Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "A previous Quit check or cancellation is still pending",
        )));
    } else if let Err(error) = attempt.prepare_quit() {
        let _ = reply.send(Err(error));
    } else {
        *pending_quit = Some(PendingQuit::Checking {
            reply,
            cancel: None,
        });
    }
}

pub(super) fn cancel(
    attempt: &mut BackendAttempt,
    pending_quit: &mut Option<PendingQuit>,
    reply: Sender<io::Result<()>>,
) {
    match pending_quit {
        Some(PendingQuit::Checking { cancel, .. } | PendingQuit::Canceling(cancel))
            if cancel.is_none() =>
        {
            *cancel = Some(reply);
        }
        Some(PendingQuit::Prepared) => {
            if let Err(error) = attempt.cancel_quit() {
                let _ = reply.send(Err(error));
            } else {
                *pending_quit = Some(PendingQuit::Canceling(Some(reply)));
            }
        }
        Some(_) => {
            let _ = reply.send(Err(io::Error::other("Quit cancellation is pending")));
        }
        None => {
            let _ = reply.send(Ok(()));
        }
    }
}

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
