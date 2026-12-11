//! Tests for startup and shutdown handshake state transitions.
use app_lib::{
    control_message::{
        BackendControl, BeginDeletionResult, QuitDraftState, QuitState, StartupFailureKind,
    },
    feedback_coordinator::{ConversationFeedback, FeedbackKind, SoundOrder},
    startup_handshake::{HandshakeAction, StartupHandshake},
};

fn ready() -> BackendControl {
    BackendControl::Ready {
        protocol_version: 1,
        endpoint: "http://127.0.0.1:42".into(),
    }
}

fn quit_state() -> BackendControl {
    BackendControl::QuitState {
        sessions: vec![],
        omitted: None,
        drafts: QuitDraftState::Ready { at_risk: 0 },
        pending_deletion_shutdown: false,
        connected_frontends: 2,
    }
}

fn feedback() -> ConversationFeedback {
    ConversationFeedback {
        kind: FeedbackKind::Completion,
        session_id: Some("session".into()),
        session_label: None,
        operation_id: None,
        message: "Response finished.".into(),
        foreground_message: None,
        completion: true,
        speech: true,
        sound: true,
        sound_order: SoundOrder::SoundFirst,
        sound_theme: String::new(),
    }
}

#[test]
fn local_network_status_requires_readiness() {
    let mut handshake = StartupHandshake::default();
    let status = || BackendControl::LocalNetworkStatus {
        active: true,
        error: None,
    };
    assert!(handshake.accept(status()).is_err());
    handshake.accept(BackendControl::OwnerHeld {}).unwrap();
    handshake
        .accept(BackendControl::LogLevel { debug: false })
        .unwrap();
    handshake.accept(ready()).unwrap();
    assert_eq!(
        handshake.accept(status()).unwrap(),
        HandshakeAction::LocalNetworkStatus(true, None)
    );
}

#[test]
fn accepts_feedback_only_after_readiness() {
    let mut handshake = StartupHandshake::default();
    let message = || BackendControl::ConversationFeedback {
        feedback: feedback(),
    };
    assert!(handshake.accept(message()).is_err());
    handshake.accept(BackendControl::OwnerHeld {}).unwrap();
    assert!(handshake.accept(message()).is_err());
    handshake
        .accept(BackendControl::LogLevel { debug: false })
        .unwrap();
    handshake.accept(ready()).unwrap();
    assert_eq!(
        handshake.accept(message()).unwrap(),
        HandshakeAction::ConversationFeedback(feedback())
    );
}

#[test]
fn session_name_updates_require_readiness() {
    let update = || BackendControl::ConversationSessionName {
        session_id: "session".into(),
        name: Some("Renamed".into()),
    };
    let mut handshake = StartupHandshake::default();
    assert!(handshake.accept(update()).is_err());
    handshake.accept(BackendControl::OwnerHeld {}).unwrap();
    handshake
        .accept(BackendControl::LogLevel { debug: false })
        .unwrap();
    handshake.accept(ready()).unwrap();
    assert_eq!(
        handshake.accept(update()).unwrap(),
        HandshakeAction::ConversationSessionName("session".into(), Some("Renamed".into()))
    );
}

#[test]
fn feedback_acknowledgment_requires_a_request_after_readiness() {
    let mut handshake = StartupHandshake::default();
    assert!(handshake.request_feedback().is_err());
    assert!(
        handshake
            .accept(BackendControl::ConversationFeedbackEnabled {})
            .is_err()
    );
    handshake.accept(BackendControl::OwnerHeld {}).unwrap();
    handshake
        .accept(BackendControl::LogLevel { debug: false })
        .unwrap();
    handshake.accept(ready()).unwrap();
    assert!(
        handshake
            .accept(BackendControl::ConversationFeedbackEnabled {})
            .is_err()
    );
    handshake.request_feedback().unwrap();
    assert!(handshake.feedback_pending());
    assert!(handshake.request_feedback().is_err());
    assert_eq!(
        handshake
            .accept(BackendControl::ConversationFeedbackEnabled {})
            .unwrap(),
        HandshakeAction::ConversationFeedbackEnabled
    );
    assert!(!handshake.feedback_pending());
    assert!(
        handshake
            .accept(BackendControl::ConversationFeedbackEnabled {})
            .is_err()
    );
    assert!(handshake.request_feedback().is_err());
}

#[test]
fn owner_must_be_held_before_start_and_readiness() {
    let mut handshake = StartupHandshake::default();
    assert!(!handshake.expects_ready());
    assert!(!handshake.is_ready());
    assert!(handshake.accept(quit_state()).is_err());
    assert!(
        handshake
            .accept(BackendControl::SessionDeletionBegun {
                request_id: "1".into(),
                result: BeginDeletionResult::Ready {
                    token: "token".into()
                },
            })
            .is_err()
    );
    assert!(handshake.accept(ready()).is_err());
    assert!(
        handshake
            .accept(BackendControl::LogLevel { debug: false })
            .is_err()
    );
    assert_eq!(
        handshake.accept(BackendControl::OwnerHeld {}).unwrap(),
        HandshakeAction::SendStart
    );
    assert!(handshake.accept(BackendControl::OwnerHeld {}).is_err());
    assert!(handshake.accept(ready()).is_err());
    assert_eq!(
        handshake
            .accept(BackendControl::LogLevel { debug: true })
            .unwrap(),
        HandshakeAction::SetLogLevel(true)
    );
    assert!(handshake.expects_ready());
    assert_eq!(
        handshake.accept(ready()).unwrap(),
        HandshakeAction::Ready("http://127.0.0.1:42".into())
    );
    assert!(handshake.is_ready());
    assert_eq!(
        handshake
            .accept(BackendControl::SessionDeletionBegun {
                request_id: "1".into(),
                result: BeginDeletionResult::Ready {
                    token: "token".into()
                },
            })
            .unwrap(),
        HandshakeAction::SessionDeletionBegun(
            "1".into(),
            BeginDeletionResult::Ready {
                token: "token".into()
            }
        )
    );
    assert!(handshake.accept(ready()).is_err());
    assert_eq!(
        handshake.accept(quit_state()).unwrap(),
        HandshakeAction::QuitState(QuitState {
            sessions: vec![],
            omitted: None,
            drafts: QuitDraftState::Ready { at_risk: 0 },
            pending_deletion_shutdown: false,
            connected_frontends: 2,
        })
    );
    assert_eq!(
        handshake.accept(BackendControl::QuitCanceled {}).unwrap(),
        HandshakeAction::QuitCanceled
    );
    assert_eq!(
        handshake
            .accept(BackendControl::LogLevel { debug: false })
            .unwrap(),
        HandshakeAction::SetLogLevel(false)
    );
}

#[test]
fn startup_failure_before_ownership_is_terminal() {
    let mut handshake = StartupHandshake::default();
    let failure = BackendControl::StartupFailure {
        kind: StartupFailureKind::Control,
        message: "Cannot hold owner".into(),
        path: None,
    };
    assert!(matches!(
        handshake.accept(failure).unwrap(),
        HandshakeAction::Failure(_)
    ));
    assert!(handshake.has_failed());
    assert!(handshake.accept(BackendControl::OwnerHeld {}).is_err());
}

#[test]
fn reports_operational_errors_without_replaying_startup() {
    let mut handshake = StartupHandshake::default();
    handshake.accept(BackendControl::OwnerHeld {}).unwrap();
    assert!(matches!(
        handshake
            .accept(BackendControl::BackendFailure {
                message: "Logging failed".into()
            })
            .unwrap(),
        HandshakeAction::Failure(_)
    ));
    handshake
        .accept(BackendControl::LogLevel { debug: false })
        .unwrap();
    assert!(matches!(
        handshake.accept(ready()).unwrap(),
        HandshakeAction::Ready(_)
    ));
}
