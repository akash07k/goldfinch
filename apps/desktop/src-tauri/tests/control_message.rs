//! Tests for validation and serialization of control messages.
use app_lib::control_message::{
    BackendControl, BeginDeletionResult, ParentControl, QuitDraftState, QuitSession,
    StartupFailureKind,
};
use app_lib::feedback_coordinator::{ConversationFeedback, FeedbackKind, SoundOrder};

#[test]
fn session_name_updates_validate_identity_and_removal() {
    assert_eq!(
        BackendControl::parse(
            br#"{"type":"conversation-session-name","sessionId":"one","name":"Renamed"}"#
        )
        .unwrap(),
        BackendControl::ConversationSessionName {
            session_id: "one".into(),
            name: Some("Renamed".into())
        }
    );
    assert_eq!(
        BackendControl::parse(br#"{"type":"conversation-session-name","sessionId":"one"}"#)
            .unwrap(),
        BackendControl::ConversationSessionName {
            session_id: "one".into(),
            name: None
        }
    );
    for frame in [
        br#"{"type":"conversation-session-name","sessionId":""}"#.as_slice(),
        br#"{"type":"conversation-session-name","sessionId":"one","name":""}"#.as_slice(),
        br#"{"type":"conversation-session-name","sessionId":"one","name":null}"#.as_slice(),
    ] {
        assert!(BackendControl::parse(frame).is_err());
    }
}

#[test]
fn session_feedback_label_is_optional_and_session_scoped() {
    let labeled = br#"{"type":"conversation-feedback","feedback":{"kind":"error","sessionId":"one","sessionLabel":"Project: One","message":"Failed","completion":false,"speech":true,"sound":false,"soundOrder":"simultaneous","soundTheme":""}}"#;
    assert!(matches!(
        BackendControl::parse(labeled),
        Ok(BackendControl::ConversationFeedback { feedback })
            if feedback.session_label.as_deref() == Some("Project: One")
    ));
    for invalid in [
        br#"{"type":"conversation-feedback","feedback":{"kind":"error","sessionId":"one","sessionLabel":"","message":"Failed","completion":false,"speech":true,"sound":false,"soundOrder":"simultaneous","soundTheme":""}}"#.as_slice(),
        br#"{"type":"conversation-feedback","feedback":{"kind":"error","operationId":"one","sessionLabel":"Project","message":"Failed","completion":false,"speech":true,"sound":false,"soundOrder":"simultaneous","soundTheme":""}}"#.as_slice(),
    ] {
        assert!(BackendControl::parse(invalid).is_err());
    }
}

#[cfg(windows)]
#[test]
fn active_quit_warning_identifies_each_session() {
    let message = app_lib::desktop_startup::active_quit_message(
        &[
            QuitSession {
                session_id: "one".into(),
                cwd: "first folder".into(),
                name: Some("First".into()),
                queued: true,
            },
            QuitSession {
                session_id: "two".into(),
                cwd: "second folder".into(),
                name: None,
                queued: false,
            },
        ],
        None,
    );
    assert!(message.contains("First\nFolder: first folder\nSession: one"));
    assert!(message.contains("New session\nFolder: second folder\nSession: two"));
    assert!(message.contains("Pending queued or recalled messages may be lost."));
}

#[cfg(windows)]
#[test]
fn shortened_quit_warning_identifies_total_and_omitted_queued_risks() {
    use app_lib::control_message::QuitOmitted;
    let message = app_lib::desktop_startup::active_quit_message(
        &[],
        Some(&QuitOmitted {
            sessions: 180,
            queued: 90,
        }),
    );
    assert!(message.contains("Showing 0 of 180 sessions."));
    assert!(message.contains(
        "90 session(s) have queued or recalled messages, including 90 omitted session(s)."
    ));
}

#[test]
fn accepts_supported_backend_messages() {
    assert_eq!(
        BackendControl::parse(
            br#"{"type":"local-network-status","active":false,"error":"Port in use"}"#
        )
        .unwrap(),
        BackendControl::LocalNetworkStatus {
            active: false,
            error: Some("Port in use".into())
        }
    );
    for invalid in [
        br#"{"type":"local-network-status","active":true,"error":""}"#.as_slice(),
        br#"{"type":"local-network-status","active":true,"error":null}"#.as_slice(),
        br#"{"type":"local-network-status","active":true,"url":"http://127.0.0.1"}"#.as_slice(),
    ] {
        assert!(BackendControl::parse(invalid).is_err());
    }
    assert_eq!(
        BackendControl::parse(br#"{"type":"conversation-feedback","feedback":{"kind":"tool-start","sessionId":"session","message":"Tool read started.","completion":false,"speech":false,"sound":true,"soundOrder":"simultaneous","soundTheme":""}}"#).unwrap(),
        BackendControl::ConversationFeedback {
            feedback: ConversationFeedback {
                kind: FeedbackKind::ToolStart,
                session_id: Some("session".into()),
                session_label: None,
                operation_id: None,
                message: "Tool read started.".into(),
                foreground_message: None,
                completion: false,
                speech: false,
                sound: true,
                sound_order: SoundOrder::Simultaneous,
                sound_theme: String::new(),
            },
        }
    );
    assert!(matches!(
        BackendControl::parse(br#"{"type":"conversation-feedback","feedback":{"kind":"completion","operationId":"operation","message":"Provider sign-in complete.","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#),
        Ok(BackendControl::ConversationFeedback { feedback }) if feedback.session_id.is_none()
    ));
    assert_eq!(
        BackendControl::parse(br#"{"type":"owner-held"}"#).unwrap(),
        BackendControl::OwnerHeld {}
    );
    assert_eq!(
        BackendControl::parse(br#"{"type":"log-level","debug":true}"#).unwrap(),
        BackendControl::LogLevel { debug: true }
    );
    assert_eq!(
        BackendControl::parse(
            br#"{"type":"session-deletion-begun","requestId":"1","result":{"status":"ready","token":"token"}}"#
        )
        .unwrap(),
        BackendControl::SessionDeletionBegun {
            request_id: "1".into(),
            result: BeginDeletionResult::Ready { token: "token".into() },
        }
    );
}

#[test]
fn accepts_supported_quit_and_startup_messages() {
    assert!(matches!(
        BackendControl::parse(
            br#"{"type":"quit-state","sessions":[],"drafts":{"status":"ready","atRisk":0},"pendingDeletionShutdown":true}"#
        )
        .unwrap(),
        BackendControl::QuitState {
            pending_deletion_shutdown: true,
            ..
        }
    ));
    assert!(matches!(
        BackendControl::parse(
            br#"{"type":"quit-state","sessions":[],"omitted":{"sessions":180,"queued":90},"drafts":{"status":"ready","atRisk":3}}"#
        ),
        Ok(BackendControl::QuitState { omitted: Some(omitted), .. })
            if omitted.sessions == 180 && omitted.queued == 90
    ));
    assert_eq!(
        BackendControl::parse(
            br#"{"type":"quit-state","sessions":[],"drafts":{"status":"ready","atRisk":2}}"#
        )
        .unwrap(),
        BackendControl::QuitState {
            sessions: vec![],
            omitted: None,
            drafts: QuitDraftState::Ready { at_risk: 2 },
            pending_deletion_shutdown: false,
            connected_frontends: 0,
        }
    );
    assert_eq!(
        BackendControl::parse(br#"{"type":"quit-state","sessions":[{"sessionId":"a","cwd":"c","name":"First","queued":true},{"sessionId":"b","cwd":"d"}],"drafts":{"status":"error","message":"Missing history"}}"#)
            .unwrap(),
        BackendControl::QuitState {
            sessions: vec![QuitSession {
                session_id: "a".into(),
                cwd: "c".into(),
                name: Some("First".into()),
                queued: true
            }, QuitSession {
                session_id: "b".into(),
                cwd: "d".into(),
                name: None,
                queued: false
            }],
            omitted: None,
            drafts: QuitDraftState::Error { message: "Missing history".into() },
            pending_deletion_shutdown: false,
            connected_frontends: 0,
        }
    );
    assert_eq!(
        BackendControl::parse(
            br#"{"type":"ready","protocolVersion":1,"endpoint":"http://127.0.0.1:42"}"#
        )
        .unwrap(),
        BackendControl::Ready {
            protocol_version: 1,
            endpoint: "http://127.0.0.1:42".into(),
        }
    );
    assert_eq!(
        BackendControl::parse(
            br#"{"type":"startup-failure","kind":"invalid-settings","message":"Invalid settings","path":"settings.toml"}"#
        )
        .unwrap(),
        BackendControl::StartupFailure {
            kind: StartupFailureKind::InvalidSettings,
            message: "Invalid settings".into(),
            path: Some("settings.toml".into()),
        }
    );
}

#[test]
fn rejects_malformed_known_messages_and_unsupported_values() {
    for frame in [
        r#"{"type":"ready","protocolVersion":2,"endpoint":"http://127.0.0.1:42"}"#,
        r#"{"type":"ready","protocolVersion":1,"endpoint":"http://localhost:42"}"#,
        r#"{"type":"ready","protocolVersion":1,"endpoint":"http://127.0.0.1:0"}"#,
        r#"{"type":"ready","protocolVersion":1,"endpoint":"http://127.0.0.1:65536"}"#,
        r#"{"type":"ready","protocolVersion":1,"endpoint":"http://127.0.0.1:42","extra":true}"#,
        r#"{"type":"startup-failure","kind":"unknown","message":"failure"}"#,
        r#"{"type":"startup-failure","kind":"logging","message":"failure","path":null}"#,
        r#"{"type":"backend-failure","message":""}"#,
        r#"{"type":"owner-held","extra":true}"#,
        r#"{"type":"log-level","debug":"yes"}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"tool","sessionId":"s","message":"m","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"input","sessionId":"","message":"m","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"completion","sessionId":null,"message":"m","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"completion","message":"m","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"completion","sessionId":"s","operationId":"o","message":"m","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"input","message":"m","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"conversation-feedback","feedback":{"kind":"input","sessionId":"s","message":"","completion":false,"speech":true,"sound":true,"soundOrder":"sound-first","soundTheme":""}}"#,
        r#"{"type":"quit-state"}"#,
        r#"{"type":"quit-state","sessions":[]}"#,
        r#"{"type":"quit-state","sessions":[],"drafts":{"status":"ready","atRisk":-1}}"#,
        r#"{"type":"quit-state","sessions":[],"drafts":{"status":"error","message":""}}"#,
        r#"{"type":"quit-state","sessions":[],"omitted":{"sessions":0,"queued":0},"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"quit-state","sessions":[],"omitted":{"sessions":1,"queued":2},"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"quit-state","session":null,"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"quit-state","sessions":[{"sessionId":"","cwd":"c"}],"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"quit-state","sessions":[{"sessionId":"a","cwd":"c","name":null}],"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"quit-state","sessions":[{"sessionId":"a","cwd":"c","queued":null}],"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"quit-state","sessions":[{"sessionId":"a","cwd":"c","extra":true}],"drafts":{"status":"ready","atRisk":0}}"#,
        r#"{"type":"session-deletion-begun","requestId":"1","result":{"status":"ready","token":""}}"#,
        r#"{"type":"session-deletion-finished","requestId":"","result":{"status":"finished"}}"#,
        r#"{"type":"session-deletion-finished","requestId":"1","result":{"status":"error","message":""}}"#,
        r#"{"type":"shutdown"}"#,
        "{not json",
    ] {
        assert!(BackendControl::parse(frame.as_bytes()).is_err(), "{frame}");
    }
}

#[test]
fn serializes_parent_messages_with_shared_field_names() {
    assert_eq!(
        serde_json::to_value(ParentControl::EnableConversationFeedback).unwrap(),
        serde_json::json!({ "type": "enable-conversation-feedback" })
    );
    let start = ParentControl::Start {
        data_root: "data",
        run_directory: "logs",
        run_id: "run",
        sounds_directory: "sounds",
        frontend_directory: "frontend",
        app_version: "0.1.0",
    };
    assert_eq!(
        serde_json::to_value(start).unwrap(),
        serde_json::json!({
            "type": "start",
            "dataRoot": "data",
            "runDirectory": "logs",
            "runId": "run",
            "soundsDirectory": "sounds",
            "frontendDirectory": "frontend",
            "appVersion": "0.1.0"
        })
    );
    let begin = ParentControl::BeginSessionDeletion {
        request_id: "1",
        cwd: "cwd",
        session_file: "file",
        session_id: "id",
        token: None,
    };
    assert_eq!(
        serde_json::to_value(begin).unwrap(),
        serde_json::json!({
            "type": "begin-session-deletion",
            "requestId": "1",
            "cwd": "cwd",
            "sessionFile": "file",
            "sessionId": "id"
        })
    );
    assert_eq!(
        serde_json::to_value(ParentControl::BeginSessionDeletion {
            request_id: "2",
            cwd: "cwd",
            session_file: "file",
            session_id: "id",
            token: Some("prepared"),
        })
        .unwrap(),
        serde_json::json!({
            "type": "begin-session-deletion",
            "requestId": "2",
            "cwd": "cwd",
            "sessionFile": "file",
            "sessionId": "id",
            "token": "prepared"
        })
    );
    assert_eq!(
        serde_json::to_value(ParentControl::FinishSessionDeletion {
            request_id: "3",
            token: "prepared",
            deleted: true,
        })
        .unwrap(),
        serde_json::json!({
            "type": "finish-session-deletion",
            "requestId": "3",
            "token": "prepared",
            "deleted": true
        })
    );
}
