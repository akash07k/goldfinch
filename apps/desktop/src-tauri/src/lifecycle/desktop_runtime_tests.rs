use super::*;
use std::path::PathBuf;

fn runtime(owner: &str) -> DesktopRuntime {
    DesktopRuntime::new(owner.into(), Arc::new(Mutex::new(None)))
}

#[test]
fn runtime_info_resolves_bundled_versions_without_starting_backend() {
    let runtime = runtime("remote-info-test");
    let info = runtime
        .runtime_info(|| {
            Ok(payload::PackageInfo {
                bun_version: "1.5.0".into(),
                pi_version: "1.12.0".into(),
            })
        })
        .unwrap();
    let info = info.unwrap().unwrap();
    assert_eq!(info.bun_version, "1.5.0");
    assert_eq!(info.pi_version, "1.12.0");
    assert!(runtime.resources.lock().unwrap().run.is_none());
    let cached = runtime
        .runtime_info(|| Err("unexpected second resolution".into()))
        .unwrap();
    assert_eq!(cached.unwrap().unwrap().pi_version, "1.12.0");
}

#[test]
fn native_logging_registration_does_not_hold_startup_resources() {
    let runtime = runtime("logging-registration-test");
    runtime.resources.lock().unwrap().run = Some(LogRun {
        id: "run".into(),
        directory: PathBuf::from("logs"),
        prune_warning: None,
    });
    assert!(
        runtime
            .register_native_logging(|_| Err(io::Error::other("registration failed")))
            .is_err()
    );
    assert!(runtime.resources.lock().unwrap().debug.is_none());
    runtime
        .register_native_logging(|directory| {
            assert_eq!(directory, Path::new("logs"));
            assert!(runtime.resources.try_lock().is_ok());
            Ok(Arc::new(AtomicBool::new(false)))
        })
        .unwrap();
    assert!(runtime.resources.lock().unwrap().debug.is_some());
    runtime
        .register_native_logging(|_| Err(io::Error::other("unexpected second registration")))
        .unwrap();
}

#[test]
fn failed_finish_preserves_the_confirmed_deletion_outcome() {
    for confirmed in [false, true] {
        let runtime = runtime("deletion-finish-test");
        let (sender, receiver) = mpsc::channel();
        *runtime.shutdown.lock().unwrap() = Some(sender);
        std::thread::scope(|scope| {
            let finish = scope.spawn(|| {
                runtime.finish_session_deletion(
                    DeletionReservation {
                        id: "operation".into(),
                        token: "reservation".into(),
                    },
                    confirmed,
                )
            });
            let command = receiver.recv().unwrap();
            match command {
                RuntimeCommand::FinishDeletion { deleted, reply, .. } => {
                    assert_eq!(deleted, confirmed);
                    reply.send(Err(io::Error::other("Backend error"))).unwrap();
                }
                _ => panic!("Expected deletion finish"),
            }
            match receiver.recv().unwrap() {
                RuntimeCommand::AbandonDeletion {
                    id,
                    confirmed: outcome,
                } => {
                    assert_eq!(id, "operation");
                    assert_eq!(outcome, confirmed);
                }
                _ => panic!("Expected deletion abandonment"),
            }
            assert!(finish.join().unwrap().is_err());
        });
    }
}

#[test]
fn retry_after_shutdown_timeout_preserves_pending_update() {
    let (_fixture, update) = crate::updates::tests::prepared_update_fixture();
    let runtime = runtime("update-retry-test");
    let (sender, receiver) = mpsc::channel();
    *runtime.shutdown.lock().unwrap() = Some(sender);
    {
        let mut state = runtime.state.lock().unwrap();
        state.begin().unwrap();
        state.ready("http://127.0.0.1:1234".into()).unwrap();
    }

    runtime.request_update_shutdown(update).unwrap();
    assert!(matches!(receiver.try_recv(), Ok(RuntimeCommand::Shutdown)));
    for _ in 0..2 {
        assert!(
            runtime
                .state
                .lock()
                .unwrap()
                .shutdown_timed_out(Duration::ZERO)
        );
        runtime.request_shutdown().unwrap();
        assert!(matches!(receiver.try_recv(), Ok(RuntimeCommand::Shutdown)));
        assert!(matches!(
            *runtime.pending_action.lock().unwrap(),
            Some(AfterShutdown::Update(_))
        ));
    }

    let mut state = runtime.state.lock().unwrap();
    state.finish_shutdown();
    assert!(state.take_action_after_shutdown());
    assert!(!state.take_action_after_shutdown());
}

#[test]
fn retry_after_shutdown_failure_preserves_pending_update() {
    let (_fixture, update) = crate::updates::tests::prepared_update_fixture();
    let runtime = runtime("update-failure-retry-test");
    let (sender, receiver) = mpsc::channel();
    *runtime.shutdown.lock().unwrap() = Some(sender);
    {
        let mut state = runtime.state.lock().unwrap();
        state.begin().unwrap();
        state.ready("http://127.0.0.1:1234".into()).unwrap();
    }

    runtime.request_update_shutdown(update).unwrap();
    assert!(matches!(receiver.try_recv(), Ok(RuntimeCommand::Shutdown)));
    for _ in 0..2 {
        assert!(
            runtime
                .state
                .lock()
                .unwrap()
                .shutdown_failed("Shutdown failed.".into())
        );
        runtime.request_shutdown().unwrap();
        assert!(matches!(receiver.try_recv(), Ok(RuntimeCommand::Shutdown)));
        assert!(matches!(
            *runtime.pending_action.lock().unwrap(),
            Some(AfterShutdown::Update(_))
        ));
    }
    let mut state = runtime.state.lock().unwrap();
    state.finish_shutdown();
    assert!(state.take_action_after_shutdown());
}

#[test]
fn canceled_and_forced_shutdowns_do_not_preserve_pending_update() {
    for outcome in ["cancel", "force"] {
        for (failure, retry) in [(false, false), (true, false), (false, true), (true, true)] {
            let (_fixture, update) = crate::updates::tests::prepared_update_fixture();
            let runtime = runtime("update-retry-test");
            let (sender, _receiver) = mpsc::channel();
            *runtime.shutdown.lock().unwrap() = Some(sender);
            {
                let mut state = runtime.state.lock().unwrap();
                state.begin().unwrap();
                state.ready("http://127.0.0.1:1234".into()).unwrap();
            }

            runtime.request_update_shutdown(update).unwrap();
            {
                let mut state = runtime.state.lock().unwrap();
                assert!(state.shutdown_timed_out(Duration::ZERO));
                if failure {
                    assert!(state.shutdown_failed("Shutdown failed.".into()));
                }
            }
            if retry {
                runtime.request_shutdown().unwrap();
                assert!(
                    runtime
                        .state
                        .lock()
                        .unwrap()
                        .shutdown_timed_out(Duration::ZERO)
                );
            }
            if outcome == "cancel" {
                runtime.cancel_shutdown().unwrap();
            } else {
                runtime.force_failed_shutdown().unwrap();
            }
            assert!(
                runtime.pending_action.lock().unwrap().is_none(),
                "{outcome}"
            );
            let mut state = runtime.state.lock().unwrap();
            state.finish_shutdown();
            assert!(!state.take_action_after_shutdown(), "{outcome}");
        }
    }
}

#[test]
fn failed_canceled_and_forced_shutdowns_cancel_a_pending_switch() {
    for outcome in ["failed", "cancel", "force"] {
        let runtime = runtime("switch-cancel-test");
        let (sender, _receiver) = mpsc::channel();
        *runtime.shutdown.lock().unwrap() = Some(sender);
        {
            let mut state = runtime.state.lock().unwrap();
            state.begin().unwrap();
            state.ready("http://127.0.0.1:1234".into()).unwrap();
        }
        let waiter = crate::desktop_switch::SwitchWaiter::new().unwrap();
        let request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let process = crate::desktop_switch::owner_process(std::process::id()).unwrap();
        let _finished = runtime.prepare_switch_shutdown(request).unwrap();
        assert!(
            runtime
                .state
                .lock()
                .unwrap()
                .shutdown_timed_out(Duration::ZERO)
        );
        match outcome {
            "failed" => runtime.cancel_pending_switch().unwrap(),
            "cancel" => runtime.cancel_shutdown().unwrap(),
            "force" => runtime.force_failed_shutdown().unwrap(),
            _ => unreachable!(),
        }
        assert!(!waiter.wait(&process).unwrap(), "{outcome}");
        assert!(
            runtime.pending_action.lock().unwrap().is_none(),
            "{outcome}"
        );
    }
}
