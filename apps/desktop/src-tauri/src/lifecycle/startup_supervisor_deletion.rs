use std::{
    io,
    ops::ControlFlow,
    sync::{Mutex, mpsc::Sender},
};

use crate::{
    backend_attempt::BackendAttempt,
    control_message::{BeginDeletionResult, FinishDeletionResult},
    startup_state::StartupState,
};

use super::support::{PendingDeletion, PendingQuit, fail, next_request_id};

pub(super) struct Begin {
    pub id: String,
    pub cwd: String,
    pub session_file: String,
    pub session_id: String,
    pub token: Option<String>,
    pub reply: Sender<io::Result<String>>,
}

pub(super) fn begin(
    attempt: &mut BackendAttempt,
    pending_deletion: &mut Option<PendingDeletion>,
    pending_quit: Option<&PendingQuit>,
    request: Begin,
) {
    let Begin {
        id,
        cwd,
        session_file,
        session_id,
        token,
        reply,
    } = request;
    if pending_deletion.is_some() || pending_quit.is_some() {
        let _ = reply.send(Err(io::Error::other(
            "Session deletion or Quit is already pending",
        )));
    } else {
        match attempt.begin_session_deletion(
            &id,
            &cwd,
            &session_file,
            &session_id,
            token.as_deref(),
        ) {
            Ok(()) => {
                *pending_deletion = Some(PendingDeletion::Beginning {
                    id,
                    reply: Some(reply),
                });
            }
            Err(error) => {
                let _ = reply.send(Err(error));
            }
        }
    }
}

pub(super) struct Abandon {
    pub id: String,
    pub confirmed: bool,
}

pub(super) fn abandon(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_deletion: &mut Option<PendingDeletion>,
    request_id: &mut u64,
    notify_failure: &impl Fn(bool),
    request: Abandon,
) -> io::Result<ControlFlow<()>> {
    let Abandon { id, confirmed } = request;
    match pending_deletion.take() {
        Some(PendingDeletion::Beginning { id: active, reply }) if id == active => {
            drop(reply);
            *pending_deletion = Some(PendingDeletion::Beginning { id, reply: None });
        }
        Some(PendingDeletion::Active {
            id: active,
            token,
            cleanup_failed,
        }) if id == active => {
            if confirmed && cleanup_failed {
                return Ok(ControlFlow::Break(()));
            }
            let finish_id = next_request_id(request_id);
            if let Err(error) = attempt.finish_session_deletion(&finish_id, &token, confirmed) {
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
                    confirmed,
                    reply: None,
                });
            }
        }
        Some(PendingDeletion::Finishing {
            id: finish_id,
            operation_id,
            token,
            confirmed: was_confirmed,
            reply,
        }) if id == operation_id => {
            drop(reply);
            *pending_deletion = Some(PendingDeletion::Finishing {
                id: finish_id,
                operation_id,
                token,
                confirmed: was_confirmed || confirmed,
                reply: None,
            });
        }
        other => *pending_deletion = other,
    }
    Ok(ControlFlow::Continue(()))
}

pub(super) struct Finish {
    pub token: String,
    pub deleted: bool,
    pub reply: Sender<io::Result<()>>,
}

pub(super) fn finish(
    attempt: &mut BackendAttempt,
    pending_deletion: &mut Option<PendingDeletion>,
    request_id: &mut u64,
    request: Finish,
) {
    let Finish {
        token,
        deleted,
        reply,
    } = request;
    match pending_deletion.take() {
        Some(PendingDeletion::Active {
            id: operation_id,
            token: active,
            cleanup_failed,
        }) if active == token => {
            let id = next_request_id(request_id);
            match attempt.finish_session_deletion(&id, &token, deleted) {
                Ok(()) => {
                    *pending_deletion = Some(PendingDeletion::Finishing {
                        id,
                        operation_id,
                        token,
                        confirmed: deleted,
                        reply: Some(reply),
                    });
                }
                Err(error) => {
                    *pending_deletion = Some(PendingDeletion::Active {
                        id: operation_id,
                        token,
                        cleanup_failed,
                    });
                    let _ = reply.send(Err(error));
                }
            }
        }
        other => {
            *pending_deletion = other;
            let _ = reply.send(Err(io::Error::other("Invalid session deletion")));
        }
    }
}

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
