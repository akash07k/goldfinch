use std::{
    io,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    thread,
    time::Duration,
};

#[path = "startup_supervisor_command.rs"]
mod command;
#[path = "startup_supervisor_deletion.rs"]
mod deletion;
#[path = "startup_supervisor_exit.rs"]
mod exit;
#[path = "startup_supervisor_quit.rs"]
mod quit;
#[path = "startup_supervisor_support.rs"]
mod support;
pub use command::RuntimeCommand;
use support::{PendingQuit, fail, lock};

use crate::{
    backend_attempt::{BackendAttempt, BackendEvent},
    feedback_coordinator::ConversationFeedback,
    startup_state::{StartupPhase, StartupState},
};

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
                }) => deletion::begin(
                    &mut attempt,
                    &mut pending_deletion,
                    pending_quit.as_ref(),
                    deletion::Begin {
                        id,
                        cwd,
                        session_file,
                        session_id,
                        token,
                        reply,
                    },
                ),
                Ok(RuntimeCommand::AbandonDeletion { id, confirmed }) => {
                    if deletion::abandon(
                        &mut attempt,
                        &state,
                        &mut pending_deletion,
                        &mut request_id,
                        &notify_failure,
                        deletion::Abandon { id, confirmed },
                    )?
                    .is_break()
                    {
                        continue;
                    }
                }
                Ok(RuntimeCommand::FinishDeletion {
                    token,
                    deleted,
                    reply,
                }) => deletion::finish(
                    &mut attempt,
                    &mut pending_deletion,
                    &mut request_id,
                    deletion::Finish {
                        token,
                        deleted,
                        reply,
                    },
                ),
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
            Ok(Some(BackendEvent::QuitState(session))) => quit::state_received(
                &mut attempt,
                &state,
                &mut pending_quit,
                &notify_failure,
                session,
            )?,
            Ok(Some(BackendEvent::QuitCanceled)) => {
                quit::canceled(&mut attempt, &state, &mut pending_quit, &notify_failure)?
            }
            Ok(Some(BackendEvent::SessionDeletionBegun(id, result))) => deletion::begun(
                &mut attempt,
                &state,
                &mut pending_deletion,
                &mut request_id,
                &notify_failure,
                id,
                result,
            )?,
            Ok(Some(BackendEvent::SessionDeletionFinished(id, result))) => deletion::finished(
                &mut attempt,
                &state,
                &mut pending_deletion,
                &notify_failure,
                &id,
                result,
            )?,
            Ok(Some(BackendEvent::Failure(failure))) => {
                exit::failure(&mut attempt, &state, &notify_failure, failure)?;
            }
            Ok(Some(BackendEvent::TimedOut { termination_error })) => {
                exit::timed_out(&state, &notify_failure, termination_error)?;
            }
            Ok(Some(BackendEvent::Exited {
                status,
                stderr_tail,
                forced,
            })) => {
                exit::exited(
                    &attempt,
                    &state,
                    &notify_failure,
                    last_phase,
                    &exit::Exit {
                        status,
                        stderr_tail,
                        forced,
                    },
                )?;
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
    use super::support::set_failure;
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
