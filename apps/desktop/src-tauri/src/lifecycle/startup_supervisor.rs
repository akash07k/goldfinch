use std::{
    io,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::Receiver,
    },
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
use support::{Pending, lock};

use crate::{
    backend_attempt::{BackendAttempt, BackendEvent},
    control_message::FeedbackMute,
    feedback_coordinator::ConversationFeedback,
    startup_state::{StartupPhase, StartupState},
};

/// Supervises a backend attempt and coordinates commands, feedback, and shutdown.
///
/// # Errors
///
/// Returns an error if startup state becomes unavailable or backend control fails irrecoverably.
#[expect(
    clippy::too_many_arguments,
    reason = "The independent supervisor callbacks are separate event handlers"
)]
#[expect(
    clippy::needless_pass_by_value,
    reason = "The existing public supervisor API owns its shared state and command receiver"
)]
#[expect(
    clippy::too_many_lines,
    reason = "The supervisor keeps the backend event loop and its ordering together"
)]
pub fn supervise(
    mut attempt: BackendAttempt,
    state: Arc<Mutex<StartupState>>,
    debug: Arc<AtomicBool>,
    shutdown: Receiver<RuntimeCommand>,
    shutdown_timeout: Duration,
    notify_failure: impl Fn(bool),
    on_feedback: impl Fn(ConversationFeedback) -> io::Result<()>,
    on_feedback_mute: impl Fn(FeedbackMute) -> io::Result<()>,
    on_session_name: impl Fn(String, Option<String>) -> io::Result<()>,
) -> io::Result<()> {
    let mut pending = Pending::default();
    let mut last_phase = StartupPhase::Starting;
    loop {
        if dispatch::poll(
            &mut attempt,
            &state,
            &shutdown,
            &mut pending,
            &notify_failure,
        )?
        .is_break()
        {
            continue;
        }
        support::record_phase(&state, &mut last_phase)?;
        match attempt.poll() {
            Ok(Some(BackendEvent::LogLevel(value))) => debug.store(value, Ordering::Relaxed),
            Ok(Some(BackendEvent::LocalNetworkStatus(active, error))) => {
                lock(&state)?.set_local_network_status(active, error);
            }
            Ok(Some(BackendEvent::Ready(endpoint))) => feedback::ready(
                &mut attempt,
                &state,
                &mut pending.endpoint,
                &notify_failure,
                endpoint,
            )?,
            Ok(Some(BackendEvent::ConversationFeedbackEnabled(mute))) => feedback::enabled(
                &mut attempt,
                &state,
                &mut pending.endpoint,
                &notify_failure,
                &on_feedback_mute,
                mute,
            )?,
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
                &mut pending.quit,
                &notify_failure,
                session,
            )?,
            Ok(Some(BackendEvent::QuitCanceled)) => {
                quit::canceled(&mut attempt, &state, &mut pending.quit, &notify_failure)?;
            }
            Ok(Some(BackendEvent::SessionDeletionBegun(id, result))) => deletion::begun(
                &mut attempt,
                &state,
                &mut pending.deletion,
                &mut pending.request_id,
                &notify_failure,
                id,
                result,
            )?,
            Ok(Some(BackendEvent::SessionDeletionFinished(id, result))) => deletion::finished(
                &mut attempt,
                &state,
                &mut pending.deletion,
                &notify_failure,
                &id,
                result,
            )?,
            Ok(Some(BackendEvent::Failure(failure))) => {
                exit::failure(&mut attempt, &state, &notify_failure, failure)?;
            }
            Ok(Some(BackendEvent::TimedOut {
                termination_error,
                stage,
            })) => exit::timed_out(&state, &notify_failure, termination_error, stage)?,
            Ok(Some(BackendEvent::Exited {
                status,
                stderr_tail,
                forced,
            })) => {
                return exit::exited(
                    &attempt,
                    &state,
                    &notify_failure,
                    last_phase,
                    &exit::Exit {
                        status,
                        stderr_tail,
                        forced,
                    },
                );
            }
            Ok(None) => {}
            Err(error) => exit::control_error(&mut attempt, &state, &notify_failure, error)?,
        }
        support::finish_cycle(&state, shutdown_timeout, &notify_failure)?;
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

    #[test]
    fn timeout_reports_the_last_handshake_stage() {
        let state = Mutex::new(StartupState::default());
        state.lock().unwrap().begin().unwrap();
        exit::timed_out(&state, &|_| {}, None, "waiting for readiness").unwrap();
        let snapshot = state.lock().unwrap().snapshot();
        assert_eq!(snapshot.phase, StartupPhase::Error);
        assert_eq!(
            snapshot.message.as_deref(),
            Some(
                "Backend startup timed out while waiting for readiness. The process was forcibly stopped."
            )
        );
    }
}
