use super::*;

struct DelayedSupervisor {
    state: Arc<Mutex<StartupState>>,
    shutdown: mpsc::Sender<RuntimeCommand>,
    worker: thread::JoinHandle<std::io::Result<()>>,
    deadline: Instant,
}

fn delayed_ready_supervisor(launch: BackendLaunch) -> DelayedSupervisor {
    let attempt = BackendAttempt::spawn(launch, Duration::from_secs(10))
        .expect("spawn delayed backend fixture");
    let state = Arc::new(Mutex::new(StartupState::default()));
    state
        .lock()
        .expect("startup state mutex must not be poisoned")
        .begin()
        .expect("begin backend startup");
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
        let snapshot = state
            .lock()
            .expect("startup state mutex must not be poisoned")
            .snapshot();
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
    DelayedSupervisor {
        state,
        shutdown,
        worker,
        deadline,
    }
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
    let DelayedSupervisor {
        state,
        shutdown,
        worker,
        deadline,
    } = delayed_ready_supervisor(launch);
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
