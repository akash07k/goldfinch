use super::*;
use crate::startup_state::StartupState;
use std::sync::Arc;
use tauri::ipc::Origin;

#[test]
fn capability_rejects_other_origins_in_the_main_webview() {
    let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    let authority = context.runtime_authority_mut();
    authority
        .add_capability(capability("http://127.0.0.1:1234"))
        .unwrap();
    authority
        .add_capability(capability("http://tauri.localhost"))
        .unwrap();
    let access = |command: &str, url: &str| {
        authority.resolve_access(
            command,
            "main",
            "main",
            &Origin::Remote {
                url: url.parse().unwrap(),
            },
        )
    };
    for command in [
        "plugin:desktop|action",
        "plugin:desktop|prepare_local_backend",
        "plugin:desktop|select_connection",
        "plugin:desktop|check_updates",
        "plugin:desktop|download_update",
        "plugin:desktop|install_update",
        "plugin:desktop|open_browser_task_manager",
        "plugin:desktop|open_provider_url",
        "plugin:desktop|open_proxy_sign_in",
        "plugin:desktop|choose_folder",
        "plugin:desktop|choose_session_file",
        "plugin:desktop|choose_attachments",
        "plugin:desktop|clipboard_files",
        "plugin:desktop|quit_draft_reply",
        "plugin:desktop|begin_deletion_decision",
        "plugin:desktop|end_deletion_decision",
        "plugin:desktop|recycle_session",
        "plugin:desktop|feedback_connect",
        "plugin:desktop|feedback_connection_active",
        "plugin:desktop|feedback_disconnect",
        "plugin:desktop|feedback_claim",
        "plugin:desktop|feedback_acknowledge",
        "plugin:desktop|feedback_remember_ordered",
        "plugin:desktop|feedback_share_sequence",
        "plugin:desktop|feedback_latest",
        "plugin:desktop|feedback_repeat_reply",
        "plugin:desktop|feedback_provider_presented",
        "plugin:desktop|feedback_typing",
    ] {
        assert!(access(command, "http://127.0.0.1:1234/").is_some());
        assert!(access(command, "http://127.0.0.1:4321/").is_none());
        assert!(
            authority
                .resolve_access(
                    command,
                    "proxy-sign-in",
                    "proxy-sign-in",
                    &Origin::Remote {
                        url: "http://127.0.0.1:1234/".parse().unwrap()
                    },
                )
                .is_none()
        );
        assert!(
            authority
                .resolve_access(command, "main", "main", &Origin::Local)
                .is_some()
        );
        assert!(
            authority
                .resolve_access(command, "other", "other", &Origin::Local)
                .is_none()
        );
    }
}

#[test]
fn only_the_current_ready_origin_is_authorized() {
    let mut state = StartupState::default();
    let old = Arc::new("http://127.0.0.1:1234".to_owned());
    let current = Arc::new("http://127.0.0.1:4321".to_owned());
    state.begin().unwrap();
    state.ready(old.to_string()).unwrap();
    assert!(authorize(&state.snapshot(), &[Arc::clone(&old)]).is_ok());
    state.fail("backend stopped".into());
    assert!(authorize(&state.snapshot(), &[Arc::clone(&old)]).is_err());
    state.finish();
    state.begin().unwrap();
    state.ready(current.to_string()).unwrap();
    assert!(authorize(&state.snapshot(), &[old]).is_err());
    assert!(authorize(&state.snapshot(), &[current]).is_ok());
}

#[test]
fn diagnostics_require_the_current_document_origin() {
    let check = |url: &str, origin: &str| {
        authorize_url(&url.parse().unwrap(), &[Arc::new(origin.to_owned())]).is_ok()
    };
    assert!(check("http://127.0.0.1:1234/", "http://127.0.0.1:1234"));
    assert!(!check("http://127.0.0.1:4321/", "http://127.0.0.1:1234"));
    assert!(!check(
        "http://tauri.localhost/bootstrap.html",
        "http://127.0.0.1:1234"
    ));
    assert!(!check(
        "http://tauri.localhost/bootstrap.html",
        "http://tauri.localhost"
    ));
}

#[test]
fn embedded_frontend_requires_the_current_backend_and_main_document() {
    let mut state = StartupState::default();
    let local = Arc::new("http://tauri.localhost".to_owned());
    state.begin().unwrap();
    state.ready("http://127.0.0.1:4321".into()).unwrap();
    let check = |url: &str| {
        authorize_frontend_url(
            &state.snapshot(),
            &url.parse().unwrap(),
            &[Arc::clone(&local)],
            None,
        )
    };
    for (url, allowed) in [
        (
            "http://tauri.localhost/index.html?backend=http://127.0.0.1:4321",
            true,
        ),
        (
            "http://tauri.localhost/index.html?backend=http://127.0.0.1:1234",
            false,
        ),
        ("http://tauri.localhost/index.html", false),
        (
            "http://tauri.localhost/index.html?backend=http://127.0.0.1:4321&backend=other",
            false,
        ),
        (
            "http://tauri.localhost/bootstrap.html?backend=http://127.0.0.1:4321",
            false,
        ),
    ] {
        assert_eq!(check(url).is_ok(), allowed, "{url}");
    }
    state.fail("backend stopped".into());
    assert!(
        authorize_frontend_url(
            &state.snapshot(),
            &"http://tauri.localhost/index.html?backend=http%3A%2F%2F127.0.0.1%3A4321"
                .parse()
                .unwrap(),
            &[local],
            None,
        )
        .is_err()
    );
}

#[test]
fn reports_completed_deletion_when_releasing_ownership_fails() {
    let report = finish_recycling(
        Ok(RecycleReport {
            outcome: RecycleOutcome::PermanentlyDeleted,
            warning: Some("Windows operation failed".into()),
            cleanup_error: None,
        }),
        Err("Backend unavailable".into()),
    )
    .unwrap();
    assert_eq!(report.outcome, RecycleOutcome::PermanentlyDeleted);
    assert!(
        report
            .cleanup_error
            .unwrap()
            .contains("Backend unavailable")
    );
    assert!(report.warning.unwrap().contains("Windows operation failed"));
    assert_eq!(
        finish_recycling(
            Ok(RecycleReport {
                outcome: RecycleOutcome::CanceledOrAborted,
                warning: None,
                cleanup_error: None,
            }),
            Ok(())
        )
        .unwrap()
        .outcome,
        RecycleOutcome::CanceledOrAborted
    );
}
