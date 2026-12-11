//! Integration tests for backend launch attempts and shutdown.
#![cfg(windows)]

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex, atomic::AtomicBool, mpsc},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use app_lib::{
    backend_attempt::{BackendAttempt, BackendEvent, BackendLaunch},
    control_message::{
        BackendControl, BeginDeletionResult, FinishDeletionResult, StartupFailureKind,
    },
    session_owner::{SessionOwner, try_acquire},
    startup_state::{StartupPhase, StartupState},
    startup_supervisor::{RuntimeCommand, supervise},
};

#[path = "common/backend_attempt_feedback.rs"]
mod backend_attempt_feedback;
#[path = "common/backend_attempt_shutdown.rs"]
mod backend_attempt_shutdown;
#[path = "common/backend_exit_logging.rs"]
mod backend_exit_logging;
#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/delayed_backend.rs"]
mod delayed_backend;
#[path = "common/deletion_control.rs"]
mod deletion_control;
#[path = "common/isolated.rs"]
mod isolated;

fn run_isolated(test: &str) -> bool {
    const ISOLATED: &str = "GOLDFINCH_BACKEND_ATTEMPT_TEST_ROOT";
    if std::env::var_os(ISOLATED).is_some() {
        return false;
    }
    let root = isolated::root("goldfinch-backend-attempt-isolated");
    fs::copy(bun(), root.join("bun.exe")).unwrap();
    let mut environment = isolated::environment(&root);
    let path = environment
        .iter_mut()
        .find(|(name, _)| *name == "PATH")
        .unwrap();
    path.1 =
        std::env::join_paths(std::iter::once(root.clone()).chain(std::env::split_paths(&path.1)))
            .unwrap();
    let (status, output) = isolated::run_with_env(
        &root,
        &std::env::current_exe().unwrap(),
        ISOLATED,
        test,
        Duration::from_secs(30),
        Some(&environment),
    );
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    true
}

fn bun() -> PathBuf {
    let output = Command::new("bun")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(output.status.success());
    PathBuf::from(String::from_utf8(output.stdout).unwrap().trim())
}

fn fixture() -> (PathBuf, SessionOwner, BackendLaunch) {
    let id = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let root = std::env::temp_dir().join(format!("goldfinch-attempt-test-{id}"));
    let logs = root.join("logs");
    fs::create_dir_all(&logs).unwrap();
    let owner = format!("Local\\goldfinch-test-{id}");
    let guard = try_acquire(&owner).unwrap().unwrap();
    let backend = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .join("main.ts")
        .canonicalize()
        .unwrap();
    let path = backend.to_str().unwrap();
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let script = format!("await import({});", serde_json::to_string(path).unwrap());
    let wrapper = root.join("guarded-backend.js");
    fs::write(&wrapper, common::block_backend_network(&script)).unwrap();
    let launch = BackendLaunch {
        executable: bun(),
        arguments: vec!["--no-install".into(), wrapper.into_os_string()],
        pi_resources: root.join("pi"),
        owner,
        pipe: format!(r"\\.\pipe\goldfinch-test-{id}"),
        data_root: root.join("data").to_str().unwrap().into(),
        run_directory: logs.to_str().unwrap().into(),
        run_id: "attempt-test".into(),
        sounds_directory: root.join("sounds").to_str().unwrap().into(),
        frontend_directory: root.join("frontend").to_str().unwrap().into(),
        app_version: "0.1.0".into(),
    };
    (root, guard, launch)
}

#[test]
fn launches_the_real_backend_and_observes_graceful_exit() {
    if run_isolated("launches_the_real_backend_and_observes_graceful_exit") {
        return;
    }
    let (root, _owner, launch) = fixture();
    let session_file = root.join("session.jsonl");
    let session = serde_json::json!({
        "type": "session",
        "id": "fixture",
        "cwd": root.to_str().unwrap(),
    });
    fs::write(&session_file, format!("{session}\n")).unwrap();
    let mut attempt = BackendAttempt::spawn(launch, Duration::from_secs(10)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut ready = false;
    let mut network_reported = false;
    loop {
        assert!(Instant::now() < deadline, "Backend attempt did not settle");
        match attempt.poll().unwrap() {
            Some(BackendEvent::LogLevel(false)) => {}
            Some(BackendEvent::Ready(endpoint)) => {
                assert!(endpoint.starts_with("http://127.0.0.1:"));
                ready = true;
                attempt
                    .begin_session_deletion(
                        "begin",
                        root.to_str().unwrap(),
                        session_file.to_str().unwrap(),
                        "fixture",
                        None,
                    )
                    .unwrap();
            }
            Some(BackendEvent::SessionDeletionBegun(id, BeginDeletionResult::Ready { token })) => {
                assert_eq!(id, "begin");
                attempt
                    .finish_session_deletion("finish", &token, false)
                    .unwrap();
            }
            Some(BackendEvent::SessionDeletionFinished(id, FinishDeletionResult::Finished {})) => {
                assert_eq!(id, "finish");
                attempt.prepare_quit().unwrap();
            }
            Some(BackendEvent::QuitState(state)) => {
                assert!(state.sessions.is_empty());
                assert_eq!(
                    state.drafts,
                    app_lib::control_message::QuitDraftState::Ready { at_risk: 0 }
                );
                attempt.cancel_quit().unwrap();
            }
            Some(BackendEvent::QuitCanceled) => {
                attempt.request_shutdown().unwrap();
            }
            Some(BackendEvent::Exited {
                status,
                stderr_tail,
                forced,
            }) => {
                assert!(ready && status.success() && !forced);
                assert!(stderr_tail.is_empty());
                break;
            }
            None => thread::sleep(Duration::from_millis(10)),
            Some(BackendEvent::LocalNetworkStatus(active, error)) => {
                assert!(!active);
                assert!(error.is_none(), "{error:?}");
                network_reported = true;
            }
            _ => panic!("Unexpected backend event"),
        }
    }
    assert!(network_reported, "Local network status was not reported");
    assert_eq!(
        fs::read_to_string(session_file).unwrap(),
        format!("{session}\n")
    );
    fs::remove_dir_all(root).unwrap();
}

fn ready_supervisor(
    launch: BackendLaunch,
) -> (
    Arc<Mutex<StartupState>>,
    mpsc::Sender<RuntimeCommand>,
    thread::JoinHandle<std::io::Result<()>>,
) {
    let attempt = BackendAttempt::spawn(launch, Duration::from_secs(10)).unwrap();
    let state = Arc::new(Mutex::new(StartupState::default()));
    state.lock().unwrap().begin().unwrap();
    let debug = Arc::new(AtomicBool::new(true));
    let (shutdown, receiver) = mpsc::channel();
    let worker_state = Arc::clone(&state);
    let worker_debug = Arc::clone(&debug);
    let worker = thread::spawn(move || {
        supervise(
            attempt,
            worker_state,
            worker_debug,
            receiver,
            Duration::from_secs(5),
            |_| {},
            |_| Ok(()),
            |_, _| Ok(()),
        )
    });
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        assert!(Instant::now() < deadline, "Backend did not reach readiness");
        let snapshot = state.lock().unwrap().snapshot();
        if snapshot.phase == StartupPhase::Ready {
            assert!(snapshot.endpoint.unwrap().starts_with("http://127.0.0.1:"));
            break;
        }
        assert_ne!(
            snapshot.phase,
            StartupPhase::Error,
            "{:?}",
            snapshot.message
        );
        thread::sleep(Duration::from_millis(10));
    }
    assert!(!debug.load(std::sync::atomic::Ordering::Relaxed));
    (state, shutdown, worker)
}

#[test]
fn supervises_the_real_backend_until_its_confirmed_exit() {
    if run_isolated("supervises_the_real_backend_until_its_confirmed_exit") {
        return;
    }
    let (root, _owner, launch) = fixture();
    let (state, shutdown, worker) = ready_supervisor(launch);
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    assert!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
            .sessions
            .is_empty()
    );
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CancelQuit(reply)).unwrap();
    result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    let (reply, abandoned) = mpsc::channel();
    drop(abandoned);
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CancelQuit(reply)).unwrap();
    result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CancelQuit(reply)).unwrap();
    result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    assert!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
            .sessions
            .is_empty()
    );
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    worker.join().unwrap().unwrap();
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Stopped);
    assert!(!snapshot.retry_allowed);
    assert!(snapshot.message.is_none());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn late_quit_reply_is_canceled_before_another_quit_can_proceed() {
    let (root, owner, mut launch) = fixture();
    let waiting = root.join("waiting");
    let release = root.join("release");
    let backend = root.join("delayed-quit.ts");
    delayed_backend::write(&backend, &root);
    launch.arguments[1] = backend.into_os_string();
    let owner_name = launch.owner.clone();
    let attempt = BackendAttempt::spawn(launch, Duration::from_secs(10)).unwrap();
    let state = Arc::new(Mutex::new(StartupState::default()));
    state.lock().unwrap().begin().unwrap();
    let (shutdown, receiver) = mpsc::channel();
    let worker_state = Arc::clone(&state);
    let worker = thread::spawn(move || {
        supervise(
            attempt,
            worker_state,
            Arc::new(AtomicBool::new(false)),
            receiver,
            Duration::from_secs(5),
            |_| {},
            |_| Ok(()),
            |_, _| Ok(()),
        )
    });
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let snapshot = state.lock().unwrap().snapshot();
        if snapshot.phase == StartupPhase::Ready {
            break;
        }
        assert_ne!(
            snapshot.phase,
            StartupPhase::Error,
            "{:?}",
            snapshot.message
        );
        assert!(Instant::now() < deadline, "Backend did not reach readiness");
        thread::sleep(Duration::from_millis(10));
    }
    drop(owner);
    assert!(try_acquire(&owner_name).unwrap().is_none());
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    while !waiting.exists() {
        assert!(
            Instant::now() < deadline,
            "Quit check did not reach the backend"
        );
        thread::sleep(Duration::from_millis(10));
    }
    assert!(result.recv_timeout(Duration::from_millis(100)).is_err());
    drop(result);
    let (reply, canceled) = mpsc::channel();
    shutdown.send(RuntimeCommand::CancelQuit(reply)).unwrap();
    assert!(canceled.recv_timeout(Duration::from_millis(100)).is_err());
    let (reply, duplicate) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    let duplicate_error = duplicate
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap_err();
    assert!(try_acquire(&owner_name).unwrap().is_none());
    fs::write(root.join("stall-cancel"), b"stall").unwrap();
    fs::write(&release, b"release").unwrap();
    while !root.join("cancel-waiting").exists() {
        assert!(Instant::now() < deadline, "Quit cancellation did not start");
        thread::sleep(Duration::from_millis(10));
    }
    let (reply, duplicate) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    let cancellation_error = duplicate
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
        .unwrap_err();
    fs::write(root.join("cancel-release"), b"release").unwrap();
    canceled
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    assert!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
            .sessions
            .is_empty()
    );
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CancelQuit(reply)).unwrap();
    result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    fs::remove_file(&waiting).unwrap();
    fs::remove_file(&release).unwrap();
    let (reply, unanswered) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    while !waiting.exists() {
        assert!(Instant::now() < deadline, "Second Quit check did not start");
        thread::sleep(Duration::from_millis(10));
    }
    assert!(unanswered.recv_timeout(Duration::from_millis(100)).is_err());
    drop(unanswered);
    assert!(try_acquire(&owner_name).unwrap().is_none());
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::ForceQuit).unwrap();
    worker.join().unwrap().unwrap();
    assert_eq!(
        state.lock().unwrap().snapshot().phase,
        StartupPhase::Stopped
    );
    assert!(try_acquire(&owner_name).unwrap().is_some());
    fs::remove_dir_all(root).unwrap();
    assert_eq!(duplicate_error.kind(), std::io::ErrorKind::TimedOut);
    assert_eq!(cancellation_error.kind(), std::io::ErrorKind::TimedOut);
}

#[test]
fn supervisor_preserves_invalid_settings_failure() {
    if run_isolated("supervisor_preserves_invalid_settings_failure") {
        return;
    }
    let (root, _owner, launch) = fixture();
    let settings = root.join("data").join("settings.toml");
    fs::create_dir(root.join("data")).unwrap();
    let invalid = "schemaVersion = 1\n[logging]\ndebug = \"bad\"\n";
    fs::write(&settings, invalid).unwrap();
    let attempt = BackendAttempt::spawn(launch, Duration::from_secs(10)).unwrap();
    let state = Arc::new(Mutex::new(StartupState::default()));
    state.lock().unwrap().begin().unwrap();
    let (_shutdown, receiver) = mpsc::channel();
    supervise(
        attempt,
        Arc::clone(&state),
        Arc::new(AtomicBool::new(false)),
        receiver,
        Duration::from_secs(5),
        |_| {},
        |_| Ok(()),
        |_, _| Ok(()),
    )
    .unwrap();
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Error);
    assert!(
        snapshot
            .message
            .unwrap()
            .contains(settings.to_str().unwrap())
    );
    assert!(snapshot.retry_allowed);
    assert_eq!(fs::read_to_string(settings).unwrap(), invalid);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn queued_shutdown_does_not_replace_a_reported_startup_failure() {
    if run_isolated("queued_shutdown_does_not_replace_a_reported_startup_failure") {
        return;
    }
    let (root, _owner, launch) = fixture();
    let settings = root.join("data").join("settings.toml");
    fs::create_dir(root.join("data")).unwrap();
    fs::write(&settings, "schemaVersion = 1\n[logging]\ndebug = \"bad\"\n").unwrap();
    let mut attempt = BackendAttempt::spawn(launch, Duration::from_secs(10)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        assert!(
            Instant::now() < deadline,
            "Backend failure was not reported"
        );
        match attempt.poll().unwrap() {
            Some(BackendEvent::Failure(BackendControl::StartupFailure { .. })) => break,
            None => thread::sleep(Duration::from_millis(10)),
            _ => panic!("Unexpected backend event"),
        }
    }
    let state = Arc::new(Mutex::new(StartupState::default()));
    {
        let mut state = state.lock().unwrap();
        state.begin().unwrap();
        state.fail("Invalid settings".into());
    }
    let (shutdown, receiver) = mpsc::channel();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    supervise(
        attempt,
        Arc::clone(&state),
        Arc::new(AtomicBool::new(false)),
        receiver,
        Duration::from_secs(5),
        |_| {},
        |_| Ok(()),
        |_, _| Ok(()),
    )
    .unwrap();
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.message.as_deref(), Some("Invalid settings"));
    assert!(snapshot.retry_allowed);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn supervisor_reports_early_stderr_and_timeout() {
    for (script, timeout, expected) in [
        (
            "import 'goldfinch-missing-startup-fixture';",
            Duration::from_secs(10),
            "goldfinch-missing-startup-fixture",
        ),
        (
            "await Bun.sleep(60000);",
            Duration::from_millis(100),
            "timed out",
        ),
    ] {
        let (root, _owner, mut launch) = fixture();
        let backend = root.join("fixture.ts");
        fs::write(&backend, script).unwrap();
        launch.arguments[1] = backend.into_os_string();
        let attempt = BackendAttempt::spawn(launch, timeout).unwrap();
        let state = Arc::new(Mutex::new(StartupState::default()));
        state.lock().unwrap().begin().unwrap();
        let (_shutdown, receiver) = mpsc::channel();
        supervise(
            attempt,
            Arc::clone(&state),
            Arc::new(AtomicBool::new(false)),
            receiver,
            Duration::from_secs(5),
            |_| {},
            |_| Ok(()),
            |_, _| Ok(()),
        )
        .unwrap();
        let snapshot = state.lock().unwrap().snapshot();
        assert_eq!(snapshot.phase, StartupPhase::Error);
        assert!(snapshot.message.unwrap().contains(expected));
        assert!(snapshot.retry_allowed);
        fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn failed_attempt_waits_for_explicit_force_after_startup_deadline() {
    let (root, _owner, mut launch) = fixture();
    let backend = root.join("fixture.ts");
    fs::write(&backend, "await Bun.sleep(2000);").unwrap();
    launch.arguments[1] = backend.into_os_string();
    let mut attempt = BackendAttempt::spawn(launch, Duration::from_millis(300)).unwrap();
    attempt.stop_after_error();
    let state = Arc::new(Mutex::new(StartupState::default()));
    {
        let mut state = state.lock().unwrap();
        state.begin().unwrap();
        state.fail("Control failed".into());
        assert!(!state.snapshot().retry_allowed);
        assert!(state.begin().is_err());
    }
    let (shutdown, receiver) = mpsc::channel();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    let (done, finished) = mpsc::channel();
    let worker_state = Arc::clone(&state);
    thread::spawn(move || {
        let result = supervise(
            attempt,
            worker_state,
            Arc::new(AtomicBool::new(false)),
            receiver,
            Duration::from_secs(5),
            |_| {},
            |_| Ok(()),
            |_, _| Ok(()),
        );
        done.send(result).unwrap();
    });
    assert!(matches!(
        finished.recv_timeout(Duration::from_millis(700)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    let waiting = state.lock().unwrap().snapshot();
    assert_eq!(waiting.phase, StartupPhase::Error);
    assert_eq!(waiting.message.as_deref(), Some("Control failed"));
    assert!(!waiting.retry_allowed);
    state.lock().unwrap().force_stopping().unwrap();
    shutdown.send(RuntimeCommand::ForceQuit).unwrap();
    finished
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Stopped);
    fs::remove_dir_all(root).unwrap();
}
