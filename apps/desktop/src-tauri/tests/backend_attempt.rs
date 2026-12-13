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
    startup_owner::{DEBUG_OWNER_NAME, RELEASE_OWNER_NAME},
    startup_state::{StartupPhase, StartupState},
    startup_supervisor::{RuntimeCommand, supervise},
};

#[path = "common/backend_attempt_delayed_quit.rs"]
mod backend_attempt_delayed_quit;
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
    fs::copy(bun(), root.join("bun.exe")).expect("copy Bun into isolated test root");
    let mut environment = isolated::environment(&root);
    let path = environment
        .iter_mut()
        .find(|(name, _)| *name == "PATH")
        .expect("isolated environment must include PATH");
    path.1 =
        std::env::join_paths(std::iter::once(root.clone()).chain(std::env::split_paths(&path.1)))
            .expect("prepend isolated test root to PATH");
    let (status, output) = isolated::run_with_env(
        &root,
        &std::env::current_exe().expect("locate current test executable"),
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
        .expect("run Bun to locate its executable");
    assert!(output.status.success(), "Bun failed: {:?}", output.status);
    PathBuf::from(
        String::from_utf8(output.stdout)
            .expect("Bun path must be UTF-8")
            .trim(),
    )
}

fn fixture() -> (PathBuf, SessionOwner, BackendLaunch) {
    let id = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos()
    );
    let root = std::env::temp_dir().join(format!("goldfinch-attempt-test-{id}"));
    let logs = root.join("logs");
    fs::create_dir_all(&logs).expect("create backend fixture log directory");
    let owner = format!("Local\\goldfinch-test-{id}");
    let guard = try_acquire(&owner)
        .expect("acquire fixture owner")
        .expect("fixture owner must be available");
    let backend = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .join("main.ts")
        .canonicalize()
        .expect("backend entry point must exist");
    let path = backend.to_str().expect("backend path must be UTF-8");
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let script = format!(
        "await import({});",
        serde_json::to_string(path).expect("serialize backend path")
    );
    let wrapper = root.join("guarded-backend.js");
    fs::write(&wrapper, common::block_backend_network(&script))
        .expect("write guarded backend wrapper");
    let launch = BackendLaunch {
        executable: bun(),
        arguments: vec!["--no-install".into(), wrapper.into_os_string()],
        pi_resources: root.join("pi"),
        owner,
        pipe: format!(r"\\.\pipe\goldfinch-test-{id}"),
        data_root: root
            .join("data")
            .to_str()
            .expect("data path must be UTF-8")
            .into(),
        run_directory: logs.to_str().expect("log path must be UTF-8").into(),
        run_id: "attempt-test".into(),
        sounds_directory: root
            .join("sounds")
            .to_str()
            .expect("sound path must be UTF-8")
            .into(),
        frontend_directory: root
            .join("frontend")
            .to_str()
            .expect("frontend path must be UTF-8")
            .into(),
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
                assert_eq!(state.sessions, Vec::new());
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
                assert_eq!(stderr_tail, Vec::<u8>::new());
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
    let attempt = BackendAttempt::spawn(launch, Duration::from_secs(10))
        .expect("spawn backend supervisor fixture");
    let state = Arc::new(Mutex::new(StartupState::default()));
    state
        .lock()
        .expect("startup state mutex must not be poisoned")
        .begin()
        .expect("begin backend startup");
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
        let snapshot = state
            .lock()
            .expect("startup state mutex must not be poisoned")
            .snapshot();
        if snapshot.phase == StartupPhase::Ready {
            let endpoint = snapshot
                .endpoint
                .expect("ready backend must have an endpoint");
            assert!(endpoint.starts_with("http://127.0.0.1:"), "{endpoint}");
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
    assert!(
        !debug.load(std::sync::atomic::Ordering::Relaxed),
        "backend must disable debug logging"
    );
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
    assert_eq!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
            .sessions,
        Vec::new()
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
    assert_eq!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
            .sessions,
        Vec::new()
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
fn build_owners_keep_real_backends_independent() {
    if run_isolated("build_owners_keep_real_backends_independent") {
        return;
    }
    for debug_stops_first in [true, false] {
        let (debug_root, debug_original, mut debug_launch) = fixture();
        let (release_root, release_original, mut release_launch) = fixture();
        drop(debug_original);
        drop(release_original);
        debug_launch.owner = format!(
            "{DEBUG_OWNER_NAME}.{}",
            debug_launch.owner.trim_start_matches("Local\\")
        );
        release_launch.owner = format!(
            "{RELEASE_OWNER_NAME}.{}",
            release_launch.owner.trim_start_matches("Local\\")
        );
        release_launch.data_root.clone_from(&debug_launch.data_root);
        let debug_owner = try_acquire(&debug_launch.owner).unwrap().unwrap();
        let release_owner = try_acquire(&release_launch.owner).unwrap().unwrap();

        let (debug_state, debug_shutdown, debug_worker) = ready_supervisor(debug_launch);
        let (release_state, release_shutdown, release_worker) = ready_supervisor(release_launch);
        assert_ne!(
            debug_state.lock().unwrap().snapshot().endpoint,
            release_state.lock().unwrap().snapshot().endpoint
        );
        let debug = (debug_state, debug_shutdown, debug_worker, debug_owner);
        let release = (
            release_state,
            release_shutdown,
            release_worker,
            release_owner,
        );
        let ((first_state, first_shutdown, first_worker, first_owner), second) =
            if debug_stops_first {
                (debug, release)
            } else {
                (release, debug)
            };
        first_state.lock().unwrap().stopping().unwrap();
        first_shutdown.send(RuntimeCommand::Shutdown).unwrap();
        first_worker.join().unwrap().unwrap();
        drop(first_owner);

        let (second_state, second_shutdown, second_worker, second_owner) = second;
        let (reply, result) = mpsc::channel();
        second_shutdown
            .send(RuntimeCommand::CheckQuit(reply))
            .unwrap();
        assert_eq!(
            result
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap()
                .sessions,
            Vec::new()
        );
        second_state.lock().unwrap().stopping().unwrap();
        second_shutdown.send(RuntimeCommand::Shutdown).unwrap();
        second_worker.join().unwrap().unwrap();
        drop(second_owner);
        fs::remove_dir_all(debug_root).unwrap();
        fs::remove_dir_all(release_root).unwrap();
    }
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
