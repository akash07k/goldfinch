use super::*;
use app_lib::feedback_coordinator::{FeedbackKind, SoundOrder};
use app_lib::feedback_delivery::FeedbackDelivery;
use tauri::ipc::{Channel, InvokeResponseBody};

/// Startup limit for fixtures whose activation is never acknowledged. It is
/// the test's duration, and must still allow Bun to reach readiness first.
const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(15);

fn backend_imports() -> (String, String) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .canonicalize()
        .expect("backend source directory must exist");
    let import = |path: PathBuf| {
        let value = path.to_str().expect("backend source path must be UTF-8");
        value.strip_prefix(r"\\?\").unwrap_or(value).to_owned()
    };
    (
        import(source.join("control").join("pipe.ts")),
        import(source.join("control").join("messages.ts")),
    )
}

#[derive(Clone, Copy)]
enum ActivationReply {
    Acknowledge,
    Withhold,
}

fn activation_fixture(mode: ActivationReply) -> (PathBuf, SessionOwner, BackendLaunch) {
    let (root, owner, mut launch) = fixture();
    let (pipe, messages) = backend_imports();
    let backend = root.join("feedback-ack.ts");
    let reply = matches!(mode, ActivationReply::Acknowledge);
    fs::write(
        &backend,
        format!(
            r#"const {{ connectControlPipe }} = await import({pipe:?});
const {{ readParentControls }} = await import({messages:?});
const channel = await connectControlPipe(process.argv[3]);
await channel.send({{type: "owner-held"}});
for await (const control of readParentControls(process.stdin)) {{
  if (control.type === "start") {{
    await channel.send({{type: "log-level", debug: false}});
    await channel.send({{type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:1234"}});
  }} else if (control.type === "enable-conversation-feedback") {{
    if ({reply}) await channel.send({{type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false}});
  }} else if (control.type === "shutdown") break;
}}
await channel.close();"#,
        ),
    )
    .expect("write feedback acknowledgment fixture");
    launch.arguments[1] = backend.into_os_string();
    (root, owner, launch)
}

#[test]
fn observes_feedback_activation_acknowledgment_over_the_control_pipe() {
    let (root, _owner, launch) = activation_fixture(ActivationReply::Acknowledge);
    let mut attempt = BackendAttempt::spawn(launch, POSITIVE_WAIT).unwrap();
    let deadline = Instant::now() + POSITIVE_WAIT;
    let mut enabled = false;
    loop {
        assert!(Instant::now() < deadline, "Backend attempt did not settle");
        match attempt.poll().unwrap() {
            Some(BackendEvent::Ready(_)) => attempt.enable_conversation_feedback().unwrap(),
            Some(BackendEvent::ConversationFeedbackEnabled(_)) => {
                enabled = true;
                attempt.request_shutdown().unwrap();
            }
            Some(BackendEvent::Exited { status, .. }) => {
                assert!(status.success());
                break;
            }
            Some(BackendEvent::LogLevel(false)) | None => {}
            Some(_) => panic!("unexpected backend event"),
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert!(enabled);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn activation_without_an_acknowledgment_times_out() {
    let (root, _owner, launch) = activation_fixture(ActivationReply::Withhold);
    let mut attempt = BackendAttempt::spawn(launch, ACTIVATION_TIMEOUT).unwrap();
    let deadline = Instant::now() + POSITIVE_WAIT;
    let mut ready = false;
    let mut timed_out = false;
    loop {
        assert!(Instant::now() < deadline, "Backend attempt did not settle");
        match attempt.poll().unwrap() {
            Some(BackendEvent::Ready(_)) => {
                ready = true;
                attempt.enable_conversation_feedback().unwrap();
            }
            Some(BackendEvent::TimedOut {
                termination_error,
                stage,
            }) => {
                assert!(termination_error.is_none());
                assert_eq!(stage, "waiting for conversation feedback");
                timed_out = true;
            }
            Some(BackendEvent::Exited { .. }) => break,
            Some(BackendEvent::LogLevel(false)) | None => {}
            Some(_) => panic!("unexpected backend event"),
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert!(ready && timed_out);
    fs::remove_dir_all(root).unwrap();
}

fn delayed_activation_fixture() -> (PathBuf, SessionOwner, BackendLaunch, PathBuf, PathBuf) {
    let (root, owner, mut launch) = fixture();
    let (pipe, messages) = backend_imports();
    let backend = root.join("feedback-barrier.ts");
    let waiting = root.join("activation-waiting");
    let release = root.join("activation-release");
    fs::write(
        &backend,
        format!(
            r#"const {{ connectControlPipe }} = await import({pipe:?});
const {{ readParentControls }} = await import({messages:?});
const channel = await connectControlPipe(process.argv[3]);
await channel.send({{type: "owner-held"}});
for await (const control of readParentControls(process.stdin)) {{
  if (control.type === "start") {{
    await channel.send({{type: "log-level", debug: false}});
    await channel.send({{type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:1234"}});
  }} else if (control.type === "enable-conversation-feedback") {{
    await Bun.write({waiting:?}, "waiting");
    while (!(await Bun.file({release:?}).exists())) await Bun.sleep(10);
    await channel.send({{type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false}});
  }} else if (control.type === "shutdown") break;
}}
await channel.close();"#,
            waiting = waiting
                .to_str()
                .expect("activation waiting path must be UTF-8"),
            release = release
                .to_str()
                .expect("activation release path must be UTF-8"),
        ),
    )
    .expect("write delayed feedback fixture");
    launch.arguments[1] = backend.into_os_string();
    (root, owner, launch, waiting, release)
}

#[test]
fn supervisor_waits_for_activation_before_exposing_readiness() {
    let (root, _owner, launch, waiting, release) = delayed_activation_fixture();
    let attempt = BackendAttempt::spawn(launch, POSITIVE_WAIT).unwrap();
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
    while !waiting.exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    let snapshot = state.lock().unwrap().snapshot();
    assert!(
        waiting.exists(),
        "Backend did not receive feedback activation"
    );
    assert_eq!(snapshot.phase, StartupPhase::Starting);
    assert!(snapshot.endpoint.is_none());
    fs::write(release, b"release").unwrap();
    while state.lock().unwrap().snapshot().phase != StartupPhase::Ready && Instant::now() < deadline
    {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(state.lock().unwrap().snapshot().phase, StartupPhase::Ready);
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    worker.join().unwrap().unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn shutdown_during_activation_never_exposes_readiness() {
    let (root, _owner, launch, waiting, release) = delayed_activation_fixture();
    let attempt = BackendAttempt::spawn(launch, POSITIVE_WAIT).unwrap();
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
    while !waiting.exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    assert!(
        waiting.exists(),
        "Backend did not receive feedback activation"
    );
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    fs::write(release, b"release").unwrap();
    worker.join().unwrap().unwrap();
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Stopped);
    assert!(snapshot.endpoint.is_none());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn supervisor_does_not_expose_readiness_when_activation_times_out() {
    let (root, _owner, launch) = activation_fixture(ActivationReply::Withhold);
    let attempt = BackendAttempt::spawn(launch, ACTIVATION_TIMEOUT).unwrap();
    let state = Arc::new(Mutex::new(StartupState::default()));
    state.lock().unwrap().begin().unwrap();
    let (_shutdown, receiver) = mpsc::channel();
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
    worker.join().unwrap().unwrap();
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Error);
    assert!(snapshot.endpoint.is_none());
    let message = snapshot.message.unwrap();
    assert!(
        message.contains("startup timed out while waiting for conversation feedback"),
        "{message}"
    );
    fs::remove_dir_all(root).unwrap();
}

fn write_feedback_fixture(backend: &Path) {
    let (pipe, messages) = backend_imports();
    fs::write(
        backend,
        format!(
            r#"const {{ connectControlPipe }} = await import({pipe:?});
const {{ readParentControls }} = await import({messages:?});
const channel = await connectControlPipe(process.argv[3]);
await channel.send({{type: "owner-held"}});
for await (const control of readParentControls(process.stdin)) {{
  if (control.type === "start") {{
    await channel.send({{type: "log-level", debug: false}});
    await channel.send({{type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:1234"}});
  }} else if (control.type === "enable-conversation-feedback") {{
    await channel.send({{type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false}});
    for (const message of ["first", "second", "third"]) {{
      await channel.send({{type: "conversation-feedback", feedback: {{
        kind: "completion", sessionId: "session", message, foregroundMessage: "short", completion: true,
        speech: true, sound: message !== "third", soundOrder: "sound-first", soundTheme: ""
      }}}});
    }}
  }} else if (control.type === "shutdown") break;
}}
await channel.close();"#,
        ),
    )
    .expect("write feedback delivery fixture");
}

#[test]
fn supervises_feedback_and_reports_delivery_failure_without_stopping() {
    let (root, _owner, mut launch) = fixture();
    let backend = root.join("feedback.ts");
    write_feedback_fixture(&backend);
    launch.arguments[1] = backend.into_os_string();
    let attempt = BackendAttempt::spawn(launch, POSITIVE_WAIT).unwrap();
    let state = Arc::new(Mutex::new(StartupState::default()));
    state.lock().unwrap().begin().unwrap();
    let (shutdown, receiver) = mpsc::channel();
    let (feedback, feedback_events) = mpsc::channel();
    let delivery = Arc::new(FeedbackDelivery::with_connection(
        Arc::clone(&state),
        Arc::new(Mutex::new(None)),
    ));
    let (offers, offered) = mpsc::channel();
    let connection: u64 = delivery
        .connect(Channel::new(move |body| {
            offers.send(body).unwrap();
            Ok(())
        }))
        .unwrap()
        .parse()
        .unwrap();
    let event_delivery = Arc::clone(&delivery);
    let worker_state = Arc::clone(&state);
    let worker = thread::spawn(move || {
        supervise(
            attempt,
            worker_state,
            Arc::new(AtomicBool::new(false)),
            receiver,
            POSITIVE_WAIT,
            |_| {},
            move |event| {
                if event.message == "third" {
                    return event_delivery.deliver(event, || Ok(true));
                }
                let first = event.message == "first";
                feedback.send(event).unwrap();
                if first {
                    Err(std::io::Error::other("delivery unavailable"))
                } else {
                    Ok(())
                }
            },
            |_| Ok(()),
            |_, _| Ok(()),
        )
    });
    let first = feedback_events.recv_timeout(POSITIVE_WAIT).unwrap();
    let second = feedback_events.recv_timeout(POSITIVE_WAIT).unwrap();
    assert_eq!(first.message, "first");
    assert_eq!(second.message, "second");
    assert_eq!(second.session_id.as_deref(), Some("session"));
    assert_eq!(second.kind, FeedbackKind::Completion);
    assert!(second.completion && second.speech && second.sound);
    assert_eq!(second.sound_order, SoundOrder::SoundFirst);
    assert_eq!(second.sound_theme, "");
    let InvokeResponseBody::Json(body) = offered.recv_timeout(POSITIVE_WAIT).unwrap() else {
        panic!("expected foreground offer");
    };
    let offer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(offer["message"], "third");
    assert_eq!(offer["sessionId"], "session");
    assert_eq!(offer["foregroundMessage"], "short");
    let id: u64 = offer["id"].as_str().unwrap().parse().unwrap();
    assert!(delivery.claim(connection, id, || Ok(true)).unwrap());
    delivery.acknowledge(connection, id, true, true).unwrap();
    assert_eq!(delivery.latest().unwrap().unwrap().message, "short");
    assert!(offered.try_recv().is_err());
    let snapshot = state.lock().unwrap().snapshot();
    assert_eq!(snapshot.phase, StartupPhase::Ready);
    assert_eq!(
        snapshot.message.as_deref(),
        Some("Cannot deliver native feedback: delivery unavailable")
    );
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    worker.join().unwrap().unwrap();
    assert_eq!(
        state.lock().unwrap().snapshot().phase,
        StartupPhase::Stopped
    );
    fs::remove_dir_all(root).unwrap();
}
