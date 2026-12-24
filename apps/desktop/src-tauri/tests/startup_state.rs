//! Tests for startup-state transitions and public phase variants.
use app_lib::startup_state::{StartupPhase, StartupState};
use std::time::Duration;

#[test]
fn downstream_code_can_exhaustively_match_startup_phases() {
    fn is_terminal(phase: StartupPhase) -> bool {
        match phase {
            StartupPhase::Starting | StartupPhase::Ready | StartupPhase::Stopping => false,
            StartupPhase::Error | StartupPhase::ShutdownError | StartupPhase::Stopped => true,
        }
    }

    assert!(!is_terminal(StartupPhase::Ready));
    assert!(is_terminal(StartupPhase::Stopped));
}

#[test]
fn local_network_warning_tracks_exposure_and_failures() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.set_local_network_status(true, None);
    assert_eq!(
        state.snapshot().warnings,
        ["Local network access is enabled."]
    );
    state.set_local_network_status(false, Some("Port in use".into()));
    assert_eq!(
        state.snapshot().warnings,
        ["Local network access error: Port in use"]
    );
    state.set_local_network_status(true, Some("Cannot stop listener".into()));
    assert_eq!(
        state.snapshot().warnings,
        ["Local network access is enabled. Cannot stop listener"]
    );
    state.finish();
    assert_eq!(state.snapshot().warnings, Vec::<String>::new());
}

#[test]
fn retry_waits_for_the_failed_attempt_to_finish() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.fail("Startup timed out".into());
    assert_eq!(state.snapshot().phase, StartupPhase::Error);
    assert!(!state.snapshot().retry_allowed);
    assert!(state.begin().is_err());
    assert!(state.ready("http://127.0.0.1:1234".into()).is_err());

    state.finish();
    assert!(state.snapshot().retry_allowed);
    state.begin().unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Starting);
    assert!(!state.snapshot().retry_allowed);
}

#[test]
fn unexpected_backend_exit_invalidates_readiness() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.ready("http://127.0.0.1:1234".into()).unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Ready);
    state.finish();
    let snapshot = state.snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Error);
    assert!(snapshot.retry_allowed);
    assert!(snapshot.endpoint.is_none());
}

#[test]
fn failed_preparation_remains_retriable_with_the_error_intact() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.fail("Cannot read app manifest".into());
    state.finish();
    let snapshot = state.snapshot();
    assert_eq!(
        snapshot.message.as_deref(),
        Some("Cannot read app manifest")
    );
    assert!(snapshot.retry_allowed);
}

#[test]
fn warnings_remain_visible_together_and_survive_a_backend_retry() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.warn("Shortcut unavailable".into());
    state.warn("Sound unavailable".into());
    state.warn("Shortcut unavailable".into());
    assert_eq!(
        state.snapshot().message.as_deref(),
        Some("Shortcut unavailable\nSound unavailable")
    );
    state.fail("Backend failed".into());
    state.warn("Speech unavailable".into());
    assert_eq!(state.snapshot().message.as_deref(), Some("Backend failed"));
    state.finish();
    state.begin().unwrap();
    state.ready("http://127.0.0.1:1234".into()).unwrap();
    assert_eq!(
        state.snapshot().message.as_deref(),
        Some("Shortcut unavailable\nSound unavailable\nSpeech unavailable")
    );
    state.clear_warning("Speech unavailable");
    assert_eq!(
        state.snapshot().message.as_deref(),
        Some("Shortcut unavailable\nSound unavailable")
    );
}

#[test]
fn stopping_is_visible_and_ignores_racing_readiness() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.stopping().unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Stopping);
    state.ready("http://127.0.0.1:1234".into()).unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Stopping);
    assert!(state.snapshot().endpoint.is_none());
    assert!(state.begin().is_err());
    state.finish_shutdown();
    assert_eq!(state.snapshot().phase, StartupPhase::Stopped);
}

#[test]
fn timed_out_shutdown_can_be_retried_or_canceled_without_restarting() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.ready("http://127.0.0.1:1234".into()).unwrap();
    state.stopping().unwrap();
    assert!(state.shutdown_timed_out(Duration::ZERO));
    assert_eq!(state.snapshot().phase, StartupPhase::ShutdownError);
    assert!(!state.snapshot().retry_allowed);
    assert!(state.begin().is_err());
    state.stopping().unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Stopping);
    assert!(state.shutdown_timed_out(Duration::ZERO));
    state.cancel_shutdown().unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Error);
    assert!(!state.snapshot().retry_allowed);
    assert!(!state.shutdown_timed_out(Duration::ZERO));
    state.finish();
    assert!(state.snapshot().retry_allowed);
    assert_eq!(
        state.snapshot().message.as_deref(),
        Some("The backend has stopped and can be restarted.")
    );
}

#[test]
fn force_quit_only_starts_after_cleanup_fails() {
    let mut state = StartupState::default();
    assert!(state.force_stopping().is_err());
    state.begin().unwrap();
    state.ready("http://127.0.0.1:1234".into()).unwrap();
    assert!(state.force_stopping().is_err());
    state.stopping().unwrap();
    assert!(state.force_stopping().is_err());
    assert!(state.shutdown_timed_out(Duration::ZERO));
    state.force_stopping().unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Stopping);
    state.finish_shutdown();
    assert!(state.force_stopping().is_err());
    state.begin().unwrap();
    state.fail("Backend control failed".into());
    assert!(state.stopping().is_err());
    state.force_stopping().unwrap();
    assert_eq!(state.snapshot().phase, StartupPhase::Stopping);
}

#[test]
fn a_shutdown_failure_after_timeout_is_not_treated_as_clean_completion() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    state.stopping().unwrap();
    assert!(state.shutdown_timed_out(Duration::ZERO));
    assert!(state.shutdown_can_finish());
    state.shutdown_failed("Shutdown control failed".into());
    assert!(!state.shutdown_can_finish());
    assert_eq!(state.snapshot().phase, StartupPhase::ShutdownError);
}

#[test]
fn update_waits_for_shutdown_and_is_consumed_once() {
    let mut state = StartupState::default();
    state.begin().unwrap();
    assert!(state.stopping_for_update().is_err());
    state.ready("http://127.0.0.1:1234".into()).unwrap();
    state.stopping_for_update().unwrap();
    assert!(!state.take_action_after_shutdown());
    assert!(state.shutdown_timed_out(Duration::ZERO));
    state.finish_shutdown();
    assert!(state.take_action_after_shutdown());
    assert!(!state.take_action_after_shutdown());
}

#[test]
fn canceled_failed_and_forced_shutdowns_do_not_install() {
    for outcome in ["cancel", "failed", "force"] {
        let mut state = StartupState::default();
        state.begin().unwrap();
        state.ready("http://127.0.0.1:1234".into()).unwrap();
        state.stopping_for_update().unwrap();
        assert!(state.shutdown_timed_out(Duration::ZERO));
        match outcome {
            "cancel" => {
                state.cancel_shutdown().unwrap();
                state.finish();
            }
            "failed" => {
                assert!(state.shutdown_failed("Shutdown failed".into()));
                state.finish();
            }
            "force" => {
                state.force_stopping().unwrap();
                state.finish_shutdown();
            }
            _ => unreachable!(),
        }
        assert!(!state.take_action_after_shutdown(), "{outcome}");
    }
}
