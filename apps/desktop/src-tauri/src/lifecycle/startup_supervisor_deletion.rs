use std::{io, sync::Mutex};

use crate::{
    backend_attempt::BackendAttempt,
    control_message::{BeginDeletionResult, FinishDeletionResult},
    startup_state::StartupState,
};

use super::support::{PendingDeletion, fail, next_request_id};

pub(super) fn begun(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_deletion: &mut Option<PendingDeletion>,
    request_id: &mut u64,
    notify_failure: &impl Fn(bool),
    id: String,
    result: BeginDeletionResult,
) -> io::Result<()> {
    match pending_deletion.take() {
        Some(PendingDeletion::Beginning {
            id: expected,
            reply,
        }) if id == expected => match result {
            BeginDeletionResult::Error { message } => {
                if let Some(reply) = reply {
                    let _ = reply.send(Err(io::Error::other(message)));
                }
            }
            BeginDeletionResult::Ready { token } => {
                if reply.is_some_and(|reply| reply.send(Ok(token.clone())).is_ok()) {
                    *pending_deletion = Some(PendingDeletion::Active {
                        id,
                        token,
                        cleanup_failed: false,
                    });
                } else {
                    let finish_id = next_request_id(request_id);
                    if let Err(error) = attempt.finish_session_deletion(&finish_id, &token, false) {
                        fail(
                            state,
                            format!("Cannot release abandoned deletion: {error}"),
                            notify_failure,
                        )?;
                        attempt.stop_after_error();
                    } else {
                        *pending_deletion = Some(PendingDeletion::Finishing {
                            id: finish_id,
                            operation_id: id,
                            token,
                            confirmed: false,
                            reply: None,
                        });
                    }
                }
            }
        },
        _ => {
            fail(
                state,
                "Unexpected backend deletion reservation".into(),
                notify_failure,
            )?;
            attempt.stop_after_error();
        }
    }
    Ok(())
}

pub(super) fn finished(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_deletion: &mut Option<PendingDeletion>,
    notify_failure: &impl Fn(bool),
    id: &str,
    result: FinishDeletionResult,
) -> io::Result<()> {
    match pending_deletion.take() {
        Some(PendingDeletion::Finishing {
            id: expected,
            operation_id,
            token,
            confirmed,
            reply,
        }) if id == expected => match result {
            FinishDeletionResult::Finished {} => {
                if let Some(reply) = reply {
                    let _ = reply.send(Ok(()));
                }
            }
            FinishDeletionResult::Error { message } => {
                if let Some(reply) = reply {
                    *pending_deletion = Some(PendingDeletion::Active {
                        id: operation_id,
                        token,
                        cleanup_failed: confirmed,
                    });
                    let _ = reply.send(Err(io::Error::other(message)));
                } else if confirmed {
                    log::error!(
                        "Confirmed session deletion cleanup failed after its request timed out."
                    );
                } else {
                    fail(
                        state,
                        format!("Cannot release abandoned deletion: {message}"),
                        notify_failure,
                    )?;
                    attempt.stop_after_error();
                }
            }
        },
        _ => {
            fail(
                state,
                "Unexpected backend deletion completion".into(),
                notify_failure,
            )?;
            attempt.stop_after_error();
        }
    }
    Ok(())
}
