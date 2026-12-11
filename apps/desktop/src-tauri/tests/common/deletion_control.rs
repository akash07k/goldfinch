use super::*;
use std::io::{Read, Write};
use std::net::TcpStream;

fn post_deletion(endpoint: &str, value: &serde_json::Value) -> (String, serde_json::Value) {
    let body = value.to_string();
    let host = endpoint
        .strip_prefix("http://")
        .expect("backend endpoint must use HTTP");
    let mut connection = TcpStream::connect(host).expect("connect to backend for deletion");
    connection
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("set deletion response timeout");
    write!(
        connection,
        concat!(
            "POST /api/conversation/deletion HTTP/1.1\r\nHost: {}\r\n",
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            "Connection: close\r\n\r\n{}"
        ),
        host,
        body.len(),
        body
    )
    .expect("send deletion request");
    let mut response = String::new();
    connection
        .read_to_string(&mut response)
        .expect("read deletion response");
    let status = response
        .lines()
        .next()
        .expect("deletion response must have a status")
        .to_owned();
    let (_, body) = response
        .split_once("\r\n\r\n")
        .expect("deletion response must have headers and a body");
    let value = serde_json::from_str(body).expect("deletion response body must be valid JSON");
    (status, value)
}

#[test]
fn reserves_and_releases_deletion_over_the_real_backend() {
    if run_isolated("deletion_control::reserves_and_releases_deletion_over_the_real_backend") {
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
    let (state, shutdown, worker) = ready_supervisor(launch);
    let begin = |id: &str, reply| RuntimeCommand::BeginDeletion {
        id: id.into(),
        cwd: root.to_str().unwrap().into(),
        session_file: session_file.to_str().unwrap().into(),
        session_id: "fixture".into(),
        token: None,
        reply,
    };
    let (reply, result) = mpsc::channel();
    shutdown.send(begin("first", reply)).unwrap();
    let token = result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    assert!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .is_err()
    );
    let (reply, result) = mpsc::channel();
    shutdown
        .send(RuntimeCommand::FinishDeletion {
            token: "wrong".into(),
            deleted: false,
            reply,
        })
        .unwrap();
    assert!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .is_err()
    );
    let (reply, result) = mpsc::channel();
    shutdown
        .send(RuntimeCommand::FinishDeletion {
            token,
            deleted: false,
            reply,
        })
        .unwrap();
    result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();

    assert_abandoned_deletions_released(&shutdown, &begin);
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    worker.join().unwrap().unwrap();
    assert_eq!(
        fs::read_to_string(session_file).unwrap(),
        format!("{session}\n")
    );
    fs::remove_dir_all(root).unwrap();
}

fn assert_abandoned_deletions_released(
    shutdown: &mpsc::Sender<RuntimeCommand>,
    begin: &impl Fn(&str, mpsc::Sender<std::io::Result<String>>) -> RuntimeCommand,
) {
    for (id, drop_reply) in [("before-response", true), ("after-response", false)] {
        let (reply, result) = mpsc::channel();
        shutdown
            .send(begin(id, reply))
            .expect("begin abandoned deletion");
        if drop_reply {
            drop(result);
        } else {
            result
                .recv_timeout(Duration::from_secs(5))
                .expect("receive abandoned deletion response")
                .expect("reserve abandoned deletion");
        }
        shutdown
            .send(RuntimeCommand::AbandonDeletion {
                id: id.into(),
                confirmed: false,
            })
            .expect("abandon deletion");
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            assert!(
                Instant::now() < deadline,
                "Abandoned deletion was not released"
            );
            let (reply, result) = mpsc::channel();
            shutdown
                .send(begin("after", reply))
                .expect("retry deletion after abandonment");
            match result
                .recv_timeout(Duration::from_secs(5))
                .expect("receive retry response")
            {
                Ok(token) => {
                    let (reply, result) = mpsc::channel();
                    shutdown
                        .send(RuntimeCommand::FinishDeletion {
                            token,
                            deleted: false,
                            reply,
                        })
                        .expect("finish retry deletion");
                    result
                        .recv_timeout(Duration::from_secs(5))
                        .expect("receive finish response")
                        .expect("release retry deletion");
                    break;
                }
                Err(error) => {
                    assert!(
                        error.to_string().contains("pending"),
                        "unexpected deletion retry error: {error}"
                    );
                    thread::sleep(Duration::from_millis(10));
                }
            }
        }
    }
}

#[test]
fn claims_prepared_deletion_and_reports_native_outcomes() {
    if run_isolated("deletion_control::claims_prepared_deletion_and_reports_native_outcomes") {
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
    let (state, shutdown, worker) = ready_supervisor(launch);
    let endpoint = state.lock().unwrap().snapshot().endpoint.unwrap();
    let identity = serde_json::json!({
        "action": "prepare",
        "cwd": root.to_str().unwrap(),
        "sessionFile": session_file.to_str().unwrap(),
        "sessionId": "fixture",
    });
    for deleted in [false, true] {
        let (status, prepared) = post_deletion(&endpoint, &identity);
        assert!(status.starts_with("HTTP/1.1 202 "), "{status}");
        let token = prepared["token"].as_str().unwrap().to_owned();
        let (reply, result) = mpsc::channel();
        shutdown
            .send(RuntimeCommand::BeginDeletion {
                id: format!("prepared-{deleted}"),
                cwd: root.to_str().unwrap().into(),
                session_file: session_file.to_str().unwrap().into(),
                session_id: "fixture".into(),
                token: Some(token.clone()),
                reply,
            })
            .unwrap();
        assert_eq!(
            result
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap(),
            token
        );
        if deleted {
            fs::remove_file(&session_file).unwrap();
        }
        let (reply, result) = mpsc::channel();
        shutdown
            .send(RuntimeCommand::FinishDeletion {
                token,
                deleted,
                reply,
            })
            .unwrap();
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        assert_eq!(session_file.exists(), !deleted);
    }
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    worker.join().unwrap().unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn confirmed_deletion_failure_after_lost_reply_stays_recoverable() {
    if run_isolated(
        "deletion_control::confirmed_deletion_failure_after_lost_reply_stays_recoverable",
    ) {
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
    fs::create_dir_all(root.join("data")).unwrap();
    let legacy_path = root.join("data").join("conversation.json");
    let legacy = serde_json::json!({
        "cwd": root.to_str().unwrap(),
        "sessionFile": session_file.to_str().unwrap(),
        "persistence": "persisted",
        "draft": "fixture draft",
    })
    .to_string();
    fs::write(&legacy_path, &legacy).unwrap();
    let (state, shutdown, worker) = ready_supervisor(launch);
    let endpoint = state.lock().unwrap().snapshot().endpoint.unwrap();
    let post = |value: serde_json::Value| post_deletion(&endpoint, &value);
    let (status, prepared) = post(serde_json::json!({
        "action": "prepare",
        "cwd": root.to_str().unwrap(),
        "sessionFile": session_file.to_str().unwrap(),
        "sessionId": "fixture",
    }));
    assert!(status.contains("202"), "{status}");
    let token = prepared["token"].as_str().unwrap().to_owned();
    let (reply, result) = mpsc::channel();
    shutdown
        .send(RuntimeCommand::BeginDeletion {
            id: "confirmed".into(),
            cwd: root.to_str().unwrap().into(),
            session_file: session_file.to_str().unwrap().into(),
            session_id: "fixture".into(),
            token: Some(token.clone()),
            reply,
        })
        .unwrap();
    assert_eq!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap(),
        token
    );
    fs::remove_file(&session_file).unwrap();
    fs::write(&session_file, format!("{session}\n")).unwrap();
    let (reply, result) = mpsc::channel();
    shutdown
        .send(RuntimeCommand::FinishDeletion {
            token: token.clone(),
            deleted: true,
            reply,
        })
        .unwrap();
    drop(result);
    shutdown
        .send(RuntimeCommand::AbandonDeletion {
            id: "confirmed".into(),
            confirmed: true,
        })
        .unwrap();
    assert_confirmed_cleanup_failed(&shutdown, &endpoint, &token);
    assert_eq!(state.lock().unwrap().snapshot().phase, StartupPhase::Ready);
    assert_eq!(fs::read_to_string(&legacy_path).unwrap(), legacy);
    assert!(!root.join("data").join("drafts").exists());
    fs::remove_file(&session_file).unwrap();
    let (status, _) = post(serde_json::json!({ "action": "retry-cleanup", "token": token }));
    assert!(status.contains("200"), "{status}");
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CheckQuit(reply)).unwrap();
    assert!(matches!(
        result
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap()
            .drafts,
        app_lib::control_message::QuitDraftState::Ready { .. }
    ));
    let (reply, result) = mpsc::channel();
    shutdown.send(RuntimeCommand::CancelQuit(reply)).unwrap();
    result
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    state.lock().unwrap().stopping().unwrap();
    shutdown.send(RuntimeCommand::Shutdown).unwrap();
    worker.join().unwrap().unwrap();
    fs::remove_dir_all(root).unwrap();
}

fn assert_confirmed_cleanup_failed(
    shutdown: &mpsc::Sender<RuntimeCommand>,
    endpoint: &str,
    token: &str,
) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        assert!(Instant::now() < deadline, "Cleanup failure did not settle");
        let (_, value) = post_deletion(
            endpoint,
            &serde_json::json!({ "action": "status", "token": token }),
        );
        if value["status"] == "cleanup-failed" {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    loop {
        assert!(
            Instant::now() < deadline,
            "Supervisor did not release the finish request"
        );
        let (reply, result) = mpsc::channel();
        shutdown
            .send(RuntimeCommand::CheckQuit(reply))
            .expect("check quit after cleanup failure");
        match result
            .recv_timeout(Duration::from_secs(5))
            .expect("receive quit check after cleanup failure")
        {
            Ok(quit) => {
                assert!(
                    matches!(
                        quit.drafts,
                        app_lib::control_message::QuitDraftState::Error { .. }
                    ),
                    "failed cleanup must block the draft quit check"
                );
                let (reply, result) = mpsc::channel();
                shutdown
                    .send(RuntimeCommand::CancelQuit(reply))
                    .expect("cancel quit after cleanup failure");
                result
                    .recv_timeout(Duration::from_secs(5))
                    .expect("receive quit cancellation")
                    .expect("cancel quit");
                break;
            }
            Err(error) => {
                assert!(error.to_string().contains("pending"), "{error}");
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
}
