use super::*;

#[test]
fn reports_invalid_settings_and_preserves_the_file() {
    if run_isolated("backend_attempt_shutdown::reports_invalid_settings_and_preserves_the_file") {
        return;
    }
    let (root, _owner, launch) = fixture();
    let settings = root.join("data").join("settings.toml");
    fs::create_dir(root.join("data")).unwrap();
    let invalid = "schemaVersion = 1\n[logging]\ndebug = \"bad\"\n";
    fs::write(&settings, invalid).unwrap();
    let mut attempt = BackendAttempt::spawn(launch, POSITIVE_WAIT).unwrap();
    let deadline = Instant::now() + POSITIVE_WAIT;
    let mut reported = false;
    loop {
        assert!(Instant::now() < deadline, "Backend failure did not settle");
        match attempt.poll().unwrap() {
            Some(BackendEvent::Failure(BackendControl::StartupFailure { kind, path, .. })) => {
                assert_eq!(kind, StartupFailureKind::InvalidSettings);
                assert_eq!(path.as_deref(), settings.to_str());
                reported = true;
            }
            Some(BackendEvent::Exited { status, forced, .. }) => {
                assert!(reported && !status.success() && !forced);
                break;
            }
            None => thread::sleep(Duration::from_millis(10)),
            _ => panic!("Unexpected backend event"),
        }
    }
    assert_eq!(fs::read_to_string(settings).unwrap(), invalid);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn timed_out_shutdown_keeps_the_child_until_retry_cancel_or_force() {
    for action in [
        "retry",
        "cancel",
        "force",
        "late",
        "update-retry",
        "update-retry-failed-exit",
    ] {
        let failed_exit = action == "update-retry-failed-exit";
        let (root, _owner, mut launch) = fixture();
        let backend = root.join("fixture.ts");
        let release = root.join("release");
        fs::write(
            &backend,
            format!(
                "while (!(await Bun.file({:?}).exists())) await Bun.sleep(10); process.exitCode = {};",
                release.to_str().unwrap(),
                u8::from(failed_exit)
            ),
        )
        .unwrap();
        launch.arguments[1] = backend.into_os_string();
        let attempt = BackendAttempt::spawn(launch, POSITIVE_WAIT).unwrap();
        let state = Arc::new(Mutex::new(StartupState::default()));
        {
            let mut state = state.lock().unwrap();
            state.begin().unwrap();
            if action.starts_with("update-retry") {
                state.ready("http://127.0.0.1:1234".into()).unwrap();
                state.stopping_for_update().unwrap();
            } else {
                state.stopping().unwrap();
            }
        }
        let (shutdown, receiver) = mpsc::channel();
        let (notice, noticed) = mpsc::channel();
        let worker_state = Arc::clone(&state);
        let worker = thread::spawn(move || {
            supervise(
                attempt,
                worker_state,
                Arc::new(AtomicBool::new(false)),
                receiver,
                Duration::from_millis(300),
                |_| notice.send(()).unwrap(),
                |_| Ok(()),
                |_| Ok(()),
                |_, _| Ok(()),
            )
        });
        shutdown.send(RuntimeCommand::Shutdown).unwrap();
        noticed.recv_timeout(POSITIVE_WAIT).unwrap();
        assert_eq!(
            state.lock().unwrap().snapshot().phase,
            StartupPhase::ShutdownError
        );
        assert!(!worker.is_finished());
        if action == "cancel" {
            state.lock().unwrap().cancel_shutdown().unwrap();
        } else if action != "late" {
            let mut current = state.lock().unwrap();
            assert!(!failed_exit || current.shutdown_failed("Shutdown failed.".into()));
            current.stopping().unwrap();
            drop(current);
            shutdown
                .send(if action == "force" {
                    RuntimeCommand::ForceQuit
                } else {
                    RuntimeCommand::Shutdown
                })
                .unwrap();
        }
        if action == "force" {
            let deadline = Instant::now() + POSITIVE_WAIT;
            while !worker.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(10));
            }
            if !worker.is_finished() {
                fs::write(&release, b"release").unwrap();
                worker.join().unwrap().unwrap();
                fs::remove_dir_all(&root).unwrap();
                panic!("Confirmed force quit did not stop the backend");
            }
        } else {
            fs::write(release, b"release").unwrap();
        }
        worker.join().unwrap().unwrap();
        let snapshot = state.lock().unwrap().snapshot();
        if matches!(action, "cancel" | "update-retry-failed-exit") {
            assert_eq!(snapshot.phase, StartupPhase::Error);
            assert!(snapshot.retry_allowed);
        } else {
            assert_eq!(snapshot.phase, StartupPhase::Stopped);
        }
        assert_eq!(
            state.lock().unwrap().take_action_after_shutdown(),
            action == "update-retry"
        );
        fs::remove_dir_all(root).unwrap();
    }
}

#[derive(Clone, Copy)]
enum FailurePhase {
    Startup,
    Feedback,
}

fn write_control_failure_fixture(root: &Path, phase: FailurePhase) -> PathBuf {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .canonicalize()
        .expect("locate backend source");
    let import = |path: PathBuf| {
        let value = path.to_str().expect("backend source path must be UTF-8");
        value.strip_prefix(r"\\?\").unwrap_or(value).to_owned()
    };
    let trigger = root.join("trigger");
    let release = root.join("release");
    let backend = root.join("control-failure.ts");
    fs::write(
        &backend,
        format!(
            r#"const {{ connectControlPipe }} = await import({pipe:?});
const {{ readParentControls }} = await import({messages:?});
const channel = await connectControlPipe(process.argv[3]);
await channel.send({{type: "owner-held"}});
for await (const control of readParentControls(process.stdin)) {{
  if (control.type === "start") {{
    if ({failure_at_start}) {{
      await channel.send({{type: "startup-failure", kind: "control", message: "fixture failure"}});
      while (!(await Bun.file({release:?}).exists())) await Bun.sleep(10);
      break;
    }} else {{
      await channel.send({{type: "log-level", debug: false}});
      await channel.send({{type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:1234"}});
    }}
  }} else if (control.type === "enable-conversation-feedback") {{
    await channel.send({{type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false}});
    while (!(await Bun.file({trigger:?}).exists())) await Bun.sleep(10);
    await channel.close();
    while (!(await Bun.file({release:?}).exists())) await Bun.sleep(10);
    break;
  }}
}}"#,
            pipe = import(source.join("control").join("pipe.ts")),
            messages = import(source.join("control").join("messages.ts")),
            failure_at_start = matches!(phase, FailurePhase::Startup),
            trigger = trigger.to_str().expect("trigger path must be UTF-8"),
            release = release.to_str().expect("release path must be UTF-8"),
        ),
    )
    .expect("write control failure fixture");
    backend
}

#[test]
fn failed_control_cleanup_can_be_force_quit_after_confirmation() {
    // Bun must reach readiness within this, and the backend must still be
    // running after it expires.
    const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
    for phase in [FailurePhase::Feedback, FailurePhase::Startup] {
        let (root, _owner, mut launch) = fixture();
        let trigger = root.join("trigger");
        let release = root.join("release");
        let backend = write_control_failure_fixture(&root, phase);
        launch.arguments[1] = backend.into_os_string();
        let start = Instant::now();
        let attempt = BackendAttempt::spawn(launch, STARTUP_TIMEOUT).unwrap();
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
                POSITIVE_WAIT,
                |_| {},
                |_| Ok(()),
                |_| Ok(()),
                |_, _| Ok(()),
            )
        });
        let deadline = Instant::now() + POSITIVE_WAIT;
        let mut reached_ready = false;
        if matches!(phase, FailurePhase::Feedback) {
            while state.lock().unwrap().snapshot().phase != StartupPhase::Ready
                && Instant::now() < deadline
            {
                thread::sleep(Duration::from_millis(10));
            }
            reached_ready = state.lock().unwrap().snapshot().phase == StartupPhase::Ready;
            fs::write(trigger, b"fail control").unwrap();
        }
        while state.lock().unwrap().snapshot().phase != StartupPhase::Error
            && Instant::now() < deadline
        {
            thread::sleep(Duration::from_millis(10));
        }
        let snapshot = state.lock().unwrap().snapshot();
        while Instant::now().duration_since(start) < STARTUP_TIMEOUT + Duration::from_millis(300)
            && !worker.is_finished()
        {
            thread::sleep(Duration::from_millis(10));
        }
        let held_open = !worker.is_finished();
        let force = if held_open {
            state.lock().unwrap().force_stopping()
        } else {
            Err(std::io::Error::other("Backend exited without confirmation"))
        };
        if force.is_ok() {
            shutdown.send(RuntimeCommand::ForceQuit).unwrap();
        }
        let deadline = Instant::now() + POSITIVE_WAIT;
        while !worker.is_finished() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        let force_finished = worker.is_finished();
        fs::write(release, b"release").unwrap();
        worker.join().unwrap().unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(snapshot.phase, StartupPhase::Error);
        assert!(!snapshot.retry_allowed);
        assert!(
            reached_ready || matches!(phase, FailurePhase::Startup),
            "Backend did not reach readiness before the control failure"
        );
        assert!(
            held_open,
            "Failed backend was terminated without confirmation"
        );
        assert!(force.is_ok(), "Cannot force quit a failed active backend");
        assert!(
            force_finished,
            "Confirmed force quit did not stop the backend"
        );
        assert_eq!(
            state.lock().unwrap().snapshot().phase,
            StartupPhase::Stopped
        );
    }
}
