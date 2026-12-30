use super::*;

#[test]
fn startup_commands_require_the_bootstrap_document() {
    let bootstrap = "http://tauri.localhost/bootstrap.html".parse().unwrap();
    let frontend = "http://tauri.localhost/index.html".parse().unwrap();
    let foreign = "http://127.0.0.1:1234/bootstrap.html".parse().unwrap();
    assert!(is_bootstrap_document("main", &bootstrap));
    assert!(!is_bootstrap_document("other", &bootstrap));
    assert!(!is_bootstrap_document("main", &frontend));
    assert!(!is_bootstrap_document("main", &foreign));
}

#[test]
fn remote_selection_is_ready_without_starting_a_local_runtime() {
    let bootstrap = Bootstrap::new("fixture".into());
    *bootstrap.remote_endpoint.lock().unwrap() = Some("https://example.test".into());
    let snapshot = bootstrap.snapshot().unwrap();
    assert_eq!(snapshot.phase, StartupPhase::Ready);
    assert_eq!(snapshot.endpoint.as_deref(), Some("https://example.test"));
    assert_eq!(
        bootstrap.runtime.snapshot().unwrap().phase,
        StartupPhase::Starting
    );
    assert!(bootstrap.select_connection(Connection::Local).is_err());
    assert_eq!(
        bootstrap.snapshot().unwrap().endpoint.as_deref(),
        Some("https://example.test")
    );
    bootstrap
        .select_connection(Connection::Remote {
            endpoint: "https://other.example/".into(),
        })
        .unwrap();
    assert_eq!(
        bootstrap.snapshot().unwrap().endpoint.as_deref(),
        Some("https://other.example")
    );
}

#[test]
fn remote_selection_retains_local_network_status() {
    let mut local = crate::startup_state::StartupState::default();
    local.begin().unwrap();
    local.paths(Some("local logs".into()), None);
    local.ready("http://127.0.0.1:1234".into()).unwrap();
    local.set_local_network_status(true, None);
    let snapshot =
        Bootstrap::remote_snapshot("https://example.test".into(), local.snapshot(), true.into());
    assert_eq!(snapshot.endpoint.as_deref(), Some("https://example.test"));
    assert!(snapshot.logs_path.is_none());
    assert_eq!(snapshot.warnings, ["Local network access is enabled."]);
    local.set_local_network_status(false, None);
    assert_eq!(
        Bootstrap::remote_snapshot("https://example.test".into(), local.snapshot(), true.into())
            .warnings,
        Vec::<String>::new()
    );
}

#[test]
fn remote_selection_keeps_local_shutdown_recovery_visible() {
    let mut local = crate::startup_state::StartupState::default();
    local.begin().unwrap();
    local.ready("http://127.0.0.1:1234".into()).unwrap();
    let remote = || "https://example.test".to_owned();
    assert_eq!(
        Bootstrap::remote_snapshot(remote(), local.snapshot(), true.into())
            .endpoint
            .as_deref(),
        Some("https://example.test")
    );
    local.stopping().unwrap();
    assert_eq!(
        Bootstrap::remote_snapshot(remote(), local.snapshot(), true.into()).phase,
        StartupPhase::Stopping
    );
    local.shutdown_timed_out(std::time::Duration::ZERO);
    assert_eq!(
        Bootstrap::remote_snapshot(remote(), local.snapshot(), true.into()).phase,
        StartupPhase::ShutdownError
    );
    local.cancel_shutdown().unwrap();
    assert!(
        Bootstrap::remote_snapshot(remote(), local.snapshot(), true.into()).warnings[0]
            .contains("Local backend: Quit canceled")
    );
    local.finish();
    assert_eq!(
        local.snapshot().message.as_deref(),
        Some("The backend has stopped and can be restarted.")
    );
}
