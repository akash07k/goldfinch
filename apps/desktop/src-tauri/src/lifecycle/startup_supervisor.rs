use std::{
    io,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender, TryRecvError},
    },
    thread,
    time::Duration,
};

#[path = "startup_supervisor_support.rs"]
mod support;
use support::{PendingDeletion, PendingQuit, fail, lock, next_request_id, set_failure};

use crate::{
    backend_attempt::{BackendAttempt, BackendEvent},
    control_message::{BackendControl, BeginDeletionResult, FinishDeletionResult, QuitState},
    feedback_coordinator::ConversationFeedback,
    startup_state::{StartupPhase, StartupState},
};

pub enum RuntimeCommand {
    Shutdown,
    ForceQuit,
    CheckQuit(Sender<io::Result<QuitState>>),
    CancelQuit(Sender<io::Result<()>>),
    BeginDeletion {
        id: String,
        cwd: String,
        session_file: String,
        session_id: String,
        token: Option<String>,
        reply: Sender<io::Result<String>>,
    },
    AbandonDeletion {
        id: String,
        confirmed: bool,
    },
    FinishDeletion {
        token: String,
        deleted: bool,
        reply: Sender<io::Result<()>>,
    },
}

#[expect(
    clippy::too_many_arguments,
    reason = "The independent supervisor callbacks are separate event handlers"
)]
pub fn supervise(
    mut attempt: BackendAttempt,
    state: Arc<Mutex<StartupState>>,
    debug: Arc<AtomicBool>,
    shutdown: Receiver<RuntimeCommand>,
    shutdown_timeout: Duration,
    notify_failure: impl Fn(bool),
    on_feedback: impl Fn(ConversationFeedback) -> io::Result<()>,
    on_session_name: impl Fn(String, Option<String>) -> io::Result<()>,
) -> io::Result<()> {
    let mut pending_quit = None;
    let mut pending_deletion = None;
    let mut pending_endpoint = None;
    let mut request_id = 0;
    let mut last_phase = StartupPhase::Starting;
    loop {
        if attempt.can_force_quit() || attempt.shutdown_requested() {
            match shutdown.try_recv() {
                Ok(RuntimeCommand::Shutdown) => {
                    let stopping = lock(&state)?.snapshot().phase == StartupPhase::Stopping;
                    if stopping
                        && !attempt.shutdown_requested()
                        && let Err(error) = attempt.request_shutdown()
                    {
                        fail(
                            &state,
                            format!("Cannot request backend shutdown: {error}"),
                            &notify_failure,
                        )?;
                        attempt.stop_after_error();
                    }
                }
                Ok(RuntimeCommand::ForceQuit) => {
                    let stopping = lock(&state)?.snapshot().phase == StartupPhase::Stopping;
                    if stopping && let Err(error) = attempt.force_quit() {
                        fail(
                            &state,
                            format!("Cannot force quit the backend: {error}"),
                            &notify_failure,
                        )?;
                    }
                }
                Ok(RuntimeCommand::CheckQuit(reply)) => {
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
                        pending_quit = Some(PendingQuit::Checking {
                            reply,
                            cancel: None,
                        });
                    }
                }
                Ok(RuntimeCommand::CancelQuit(reply)) => match &mut pending_quit {
                    Some(PendingQuit::Checking { cancel, .. }) if cancel.is_none() => {
                        *cancel = Some(reply);
                    }
                    Some(PendingQuit::Canceling(cancel)) if cancel.is_none() => {
                        *cancel = Some(reply);
                    }
                    Some(PendingQuit::Prepared) => {
                        if let Err(error) = attempt.cancel_quit() {
                            let _ = reply.send(Err(error));
                        } else {
                            pending_quit = Some(PendingQuit::Canceling(Some(reply)));
                        }
                    }
                    Some(_) => {
                        let _ = reply.send(Err(io::Error::other("Quit cancellation is pending")));
                    }
                    None => {
                        let _ = reply.send(Ok(()));
                    }
                },
                Ok(RuntimeCommand::BeginDeletion {
                    id,
                    cwd,
                    session_file,
                    session_id,
                    token,
                    reply,
                }) => {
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
                                pending_deletion = Some(PendingDeletion::Beginning {
                                    id,
                                    reply: Some(reply),
                                })
                            }
                            Err(error) => {
                                let _ = reply.send(Err(error));
                            }
                        }
                    }
                }
                Ok(RuntimeCommand::AbandonDeletion { id, confirmed }) => {
                    match pending_deletion.take() {
                        Some(PendingDeletion::Beginning { id: active, reply }) if id == active => {
                            drop(reply);
                            pending_deletion = Some(PendingDeletion::Beginning { id, reply: None });
                        }
                        Some(PendingDeletion::Active {
                            id: active,
                            token,
                            cleanup_failed,
                        }) if id == active => {
                            if confirmed && cleanup_failed {
                                continue;
                            }
                            let finish_id = next_request_id(&mut request_id);
                            if let Err(error) =
                                attempt.finish_session_deletion(&finish_id, &token, confirmed)
                            {
                                fail(
                                    &state,
                                    format!("Cannot release abandoned deletion: {error}"),
                                    &notify_failure,
                                )?;
                                attempt.stop_after_error();
                            } else {
                                pending_deletion = Some(PendingDeletion::Finishing {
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
                            pending_deletion = Some(PendingDeletion::Finishing {
                                id: finish_id,
                                operation_id,
                                token,
                                confirmed: was_confirmed || confirmed,
                                reply: None,
                            });
                        }
                        other => pending_deletion = other,
                    }
                }
                Ok(RuntimeCommand::FinishDeletion {
                    token,
                    deleted,
                    reply,
                }) => match pending_deletion.take() {
                    Some(PendingDeletion::Active {
                        id: operation_id,
                        token: active,
                        cleanup_failed,
                    }) if active == token => {
                        let id = next_request_id(&mut request_id);
                        match attempt.finish_session_deletion(&id, &token, deleted) {
                            Ok(()) => {
                                pending_deletion = Some(PendingDeletion::Finishing {
                                    id,
                                    operation_id,
                                    token,
                                    confirmed: deleted,
                                    reply: Some(reply),
                                })
                            }
                            Err(error) => {
                                pending_deletion = Some(PendingDeletion::Active {
                                    id: operation_id,
                                    token,
                                    cleanup_failed,
                                });
                                let _ = reply.send(Err(error));
                            }
                        }
                    }
                    other => {
                        pending_deletion = other;
                        let _ = reply.send(Err(io::Error::other("Invalid session deletion")));
                    }
                },
                Err(TryRecvError::Empty | TryRecvError::Disconnected) => {}
            }
        }
        let phase = lock(&state)?.snapshot().phase;
        if !matches!(phase, StartupPhase::Error | StartupPhase::Stopped) {
            last_phase = phase;
        }
        match attempt.poll() {
            Ok(Some(BackendEvent::LogLevel(value))) => debug.store(value, Ordering::Relaxed),
            Ok(Some(BackendEvent::LocalNetworkStatus(active, error))) => {
                lock(&state)?.set_local_network_status(active, error)
            }
            Ok(Some(BackendEvent::Ready(endpoint))) => {
                let phase = lock(&state)?.snapshot().phase;
                if phase == StartupPhase::Starting {
                    if let Err(error) = attempt.enable_conversation_feedback() {
                        fail(
                            &state,
                            format!("Cannot enable native feedback: {error}"),
                            &notify_failure,
                        )?;
                        attempt.stop_after_error();
                    } else {
                        pending_endpoint = Some(endpoint);
                    }
                } else {
                    let ready = lock(&state)?.ready(endpoint);
                    if let Err(error) = ready {
                        fail(&state, error.to_string(), &notify_failure)?;
                        attempt.stop_after_error();
                    }
                }
            }
            Ok(Some(BackendEvent::ConversationFeedbackEnabled)) => {
                if let Some(endpoint) = pending_endpoint.take() {
                    let ready = lock(&state)?.ready(endpoint);
                    if let Err(error) = ready {
                        fail(&state, error.to_string(), &notify_failure)?;
                        attempt.stop_after_error();
                    }
                } else {
                    fail(
                        &state,
                        "Unexpected feedback activation acknowledgment".into(),
                        &notify_failure,
                    )?;
                    attempt.stop_after_error();
                }
            }
            Ok(Some(BackendEvent::ConversationFeedback(feedback))) => {
                if let Err(error) = on_feedback(feedback) {
                    log::error!("Cannot deliver native feedback: {error}");
                    lock(&state)?.warn(format!("Cannot deliver native feedback: {error}"));
                }
            }
            Ok(Some(BackendEvent::ConversationSessionName(session_id, name))) => {
                if let Err(error) = on_session_name(session_id, name) {
                    fail(
                        &state,
                        format!("Cannot update session names: {error}"),
                        &notify_failure,
                    )?;
                    attempt.stop_after_error();
                }
            }
            Ok(Some(BackendEvent::QuitState(session))) => match pending_quit.take() {
                Some(PendingQuit::Checking { reply, cancel }) => {
                    let abandoned = reply.send(Ok(session)).is_err();
                    if abandoned || cancel.is_some() {
                        if let Err(error) = attempt.cancel_quit() {
                            if let Some(cancel) = cancel {
                                let _ = cancel.send(Err(error));
                            } else {
                                fail(
                                    &state,
                                    format!("Cannot restore conversation admission: {error}"),
                                    &notify_failure,
                                )?;
                            }
                        } else {
                            pending_quit = Some(PendingQuit::Canceling(cancel));
                        }
                    } else {
                        pending_quit = Some(PendingQuit::Prepared);
                    }
                }
                _ => {
                    fail(
                        &state,
                        "Unexpected backend Quit response".into(),
                        &notify_failure,
                    )?;
                    attempt.stop_after_error();
                }
            },
            Ok(Some(BackendEvent::QuitCanceled)) => match pending_quit.take() {
                Some(PendingQuit::Canceling(reply)) => {
                    if let Some(reply) = reply {
                        let _ = reply.send(Ok(()));
                    }
                }
                _ => {
                    fail(
                        &state,
                        "Unexpected backend Quit cancellation".into(),
                        &notify_failure,
                    )?;
                    attempt.stop_after_error();
                }
            },
            Ok(Some(BackendEvent::SessionDeletionBegun(id, result))) => {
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
                                pending_deletion = Some(PendingDeletion::Active {
                                    id,
                                    token,
                                    cleanup_failed: false,
                                });
                            } else {
                                let finish_id = next_request_id(&mut request_id);
                                if let Err(error) =
                                    attempt.finish_session_deletion(&finish_id, &token, false)
                                {
                                    fail(
                                        &state,
                                        format!("Cannot release abandoned deletion: {error}"),
                                        &notify_failure,
                                    )?;
                                    attempt.stop_after_error();
                                } else {
                                    pending_deletion = Some(PendingDeletion::Finishing {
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
                            &state,
                            "Unexpected backend deletion reservation".into(),
                            &notify_failure,
                        )?;
                        attempt.stop_after_error();
                    }
                }
            }
            Ok(Some(BackendEvent::SessionDeletionFinished(id, result))) => {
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
                                pending_deletion = Some(PendingDeletion::Active {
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
                                    &state,
                                    format!("Cannot release abandoned deletion: {message}"),
                                    &notify_failure,
                                )?;
                                attempt.stop_after_error();
                            }
                        }
                    },
                    _ => {
                        fail(
                            &state,
                            "Unexpected backend deletion completion".into(),
                            &notify_failure,
                        )?;
                        attempt.stop_after_error();
                    }
                }
            }
            Ok(Some(BackendEvent::Failure(failure))) => match failure {
                BackendControl::StartupFailure { message, path, .. } => {
                    let message = match path {
                        Some(path) => format!("{message}\n{path}"),
                        None => message,
                    };
                    fail(&state, message, &notify_failure)?;
                }
                BackendControl::BackendFailure { message } => {
                    let mut current = lock(&state)?;
                    if current.snapshot().phase == StartupPhase::Ready {
                        current.warn(message);
                    } else {
                        let stopping = set_failure(&mut current, message);
                        drop(current);
                        if stopping {
                            notify_failure(true);
                        }
                        attempt.stop_after_error();
                    }
                }
                _ => {
                    fail(
                        &state,
                        "Invalid backend failure event".into(),
                        &notify_failure,
                    )?;
                    attempt.stop_after_error();
                }
            },
            Ok(Some(BackendEvent::TimedOut { termination_error })) => {
                let message = match termination_error {
                    Some(error) => format!("Backend startup timed out. Cannot stop it: {error}"),
                    None => "Backend startup timed out. The process was forcibly stopped.".into(),
                };
                let prior = lock(&state)?.snapshot();
                if prior.phase == StartupPhase::Error {
                    if let Some(detail) = prior.message {
                        fail(&state, format!("{detail}\n{message}"), &notify_failure)?;
                    } else {
                        fail(&state, message, &notify_failure)?;
                    }
                } else {
                    fail(&state, message, &notify_failure)?;
                }
            }
            Ok(Some(BackendEvent::Exited {
                status,
                stderr_tail,
                forced,
            })) => {
                let mut state = lock(&state)?;
                let phase = state.snapshot().phase;
                let stopping = state.shutdown_can_finish();
                if !attempt.shutdown_requested()
                    || (!attempt.force_quit_requested() && !status.success())
                {
                    log::error!(target: "goldfinch::backend",
                        "Backend exited unexpectedly phase={last_phase:?} code={:?}", status.code());
                }
                if phase != StartupPhase::Error
                    && phase != StartupPhase::ShutdownError
                    && !attempt.shutdown_requested()
                {
                    let detail = String::from_utf8_lossy(&stderr_tail);
                    let detail = detail.trim();
                    let message = if detail.is_empty() {
                        format!("The backend exited unexpectedly ({status}).")
                    } else {
                        format!("The backend exited unexpectedly ({status}):\n{detail}")
                    };
                    state.fail(message);
                } else if attempt.shutdown_requested()
                    && !attempt.force_quit_requested()
                    && (forced || !status.success())
                {
                    state.fail(format!(
                        "Backend shutdown did not complete cleanly ({status})."
                    ));
                }
                if stopping
                    && (attempt.force_quit_requested()
                        || (attempt.shutdown_requested() && status.success() && !forced))
                {
                    state.finish_shutdown();
                } else {
                    state.finish();
                }
                let failed_shutdown = stopping && state.snapshot().phase == StartupPhase::Error;
                drop(state);
                if failed_shutdown || phase == StartupPhase::Ready {
                    notify_failure(failed_shutdown);
                }
                return Ok(());
            }
            Ok(None) => {}
            Err(error) => {
                fail(
                    &state,
                    format!("Backend control failed: {error}"),
                    &notify_failure,
                )?;
                if attempt.is_finished() {
                    lock(&state)?.finish();
                    return Err(error);
                }
                attempt.stop_after_error();
            }
        }
        let timed_out = lock(&state)?.shutdown_timed_out(shutdown_timeout);
        if timed_out {
            notify_failure(true);
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_during_shutdown_remains_actionable() {
        let mut state = StartupState::default();
        state.begin().unwrap();
        state.stopping().unwrap();
        assert!(set_failure(&mut state, "Control failed".into()));
        let snapshot = state.snapshot();
        assert_eq!(snapshot.phase, StartupPhase::ShutdownError);
        assert!(snapshot.message.unwrap().contains("Control failed"));
        assert!(!snapshot.retry_allowed);
        assert!(!set_failure(&mut state, "Still failing".into()));
        assert_eq!(state.snapshot().phase, StartupPhase::ShutdownError);
    }
}
