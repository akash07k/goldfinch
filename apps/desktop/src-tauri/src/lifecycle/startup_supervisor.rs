use std::{
    io,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::Receiver,
    },
    thread,
    time::Duration,
};

#[path = "startup_supervisor_command.rs"]
mod command;
#[path = "startup_supervisor_deletion.rs"]
mod deletion;
#[path = "startup_supervisor_dispatch.rs"]
mod dispatch;
#[path = "startup_supervisor_exit.rs"]
mod exit;
#[path = "startup_supervisor_feedback.rs"]
mod feedback;
#[path = "startup_supervisor_quit.rs"]
mod quit;
#[path = "startup_supervisor_support.rs"]
mod support;
pub use command::RuntimeCommand;
use support::{fail, lock};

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
        if (attempt.can_force_quit() || attempt.shutdown_requested())
            && let Ok(command) = shutdown.try_recv()
            && dispatch::dispatch(
                &mut attempt,
                &state,
                &mut pending_quit,
                &mut pending_deletion,
                &mut request_id,
                &notify_failure,
                command,
            )?
            .is_break()
        {
            continue;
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
            Ok(Some(BackendEvent::Ready(endpoint))) => feedback::ready(
                &mut attempt,
                &state,
                &mut pending_endpoint,
                &notify_failure,
                endpoint,
            )?,
            Ok(Some(BackendEvent::ConversationFeedbackEnabled)) => {
                feedback::enabled(&mut attempt, &state, &mut pending_endpoint, &notify_failure)?
            }
            Ok(Some(BackendEvent::ConversationFeedback(feedback))) => {
                feedback::deliver(&state, &on_feedback, feedback)?;
            }
            Ok(Some(BackendEvent::ConversationSessionName(session_id, name))) => {
                feedback::session_name(
                    &mut attempt,
                    &state,
                    &notify_failure,
                    &on_session_name,
                    session_id,
                    name,
                )?;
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
