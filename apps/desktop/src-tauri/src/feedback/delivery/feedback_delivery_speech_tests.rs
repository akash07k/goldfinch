use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc,
};

use super::{
    ConversationFeedback, FeedbackDelivery, FeedbackKind, SoundCue, SoundOrder, SoundThemes,
    SoundWorker, SpeechWorker, StartupState,
};
use crate::feedback_coordinator::{Acknowledgment, FeedbackCoordinator, Route};
use crate::speech_worker::SpeechDelivery;
use crate::test_deadlines::POSITIVE_WAIT;
use tauri::ipc::{Channel, InvokeResponseBody};

pub(super) fn feedback() -> ConversationFeedback {
    ConversationFeedback {
        kind: FeedbackKind::Completion,
        session_id: Some("session".into()),
        session_label: None,
        operation_id: None,
        message: "Session Example: Response finished.".into(),
        foreground_message: Some("Response finished.".into()),
        completion: true,
        speech: true,
        sound: false,
        sound_order: SoundOrder::SoundFirst,
        sound_theme: String::new(),
    }
}

#[test]
fn failed_channel_send_marks_connection_inactive_without_replaying_claimed_feedback() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    let (spoken, received) = mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            spoken.send(message.to_owned()).unwrap();
            Ok(SpeechDelivery::Delivered {
                reader: "test".into(),
            })
        })
        .unwrap(),
    );
    let fail = Arc::new(AtomicBool::new(false));
    let fail_channel = Arc::clone(&fail);
    let connection: u64 = delivery
        .connect(Channel::new(move |_| {
            if fail_channel.load(Ordering::SeqCst) {
                Err(std::io::Error::other("channel failed").into())
            } else {
                Ok(())
            }
        }))
        .unwrap()
        .parse()
        .unwrap();
    assert!(delivery.connection_active(connection).unwrap());
    delivery.deliver(feedback(), || Ok(true)).unwrap();
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    fail.store(true, Ordering::SeqCst);
    let mut second = feedback();
    second.message = "Second".into();
    second.foreground_message = None;
    assert!(delivery.deliver(second, || Ok(true)).is_err());
    assert!(!delivery.connection_active(connection).unwrap());
    assert_eq!(received.recv_timeout(POSITIVE_WAIT).unwrap(), "Second");
    assert!(received.try_recv().is_err());
    assert_eq!(delivery.lock().unwrap().coordinator.uncertain().count(), 1);
    let next: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    assert!(delivery.connection_active(next).unwrap());
    assert!(!delivery.connection_active(connection).unwrap());
    assert!(received.try_recv().is_err());
}

#[test]
fn foreground_detection_runs_without_the_coordinator_lock() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    delivery.connect(Channel::new(|_| Ok(()))).unwrap();
    let probe = Arc::clone(&delivery);
    let locked = Arc::new(AtomicBool::new(false));
    let observed = Arc::clone(&locked);
    delivery
        .deliver(feedback(), move || {
            // Production detection waits for the main thread, which may want this lock.
            observed.fetch_or(probe.feedback.try_lock().is_err(), Ordering::SeqCst);
            Ok(true)
        })
        .unwrap();
    assert!(!locked.load(Ordering::SeqCst));
}

#[test]
fn sessionless_outcomes_preserve_one_owner_and_speech_preferences() {
    let mut coordinator = FeedbackCoordinator::default();
    let (connection, _) = coordinator.connect_frontend().unwrap();
    let mut event = feedback();
    event.session_id = None;
    event.operation_id = Some("operation".into());
    event.foreground_message = None;
    event.message = "Provider sign-in complete.".into();

    let Route::Foreground(first) = coordinator.accept(event.clone(), true).unwrap() else {
        panic!("expected foreground offer");
    };
    assert_eq!(
        coordinator
            .claim_frontend(connection, first.id, true)
            .unwrap(),
        super::Claim::Granted
    );
    assert_eq!(
        coordinator
            .acknowledge_frontend(connection, first.id, true, false)
            .unwrap(),
        Acknowledgment::Delivered(first)
    );
    assert!(matches!(
        coordinator.accept(event.clone(), false).unwrap(),
        Route::Native(_)
    ));
    event.speech = false;
    assert!(matches!(
        coordinator.accept(event, true).unwrap(),
        Route::Stored(_)
    ));
}

#[test]
fn channel_offers_use_string_ids_and_require_the_active_connection() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    let (sent, received) = mpsc::channel();
    let connection = delivery
        .connect(Channel::new(move |body| {
            sent.send(body).unwrap();
            Ok(())
        }))
        .unwrap();
    delivery.deliver(feedback(), || Ok(true)).unwrap();
    let InvokeResponseBody::Json(body) = received.recv().unwrap() else {
        panic!("expected JSON offer");
    };
    let offer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(offer["connection"], connection);
    assert_eq!(offer["id"], "1");
    assert_eq!(offer["message"], "Session Example: Response finished.");
    let connection = connection.parse().unwrap();
    assert!(delivery.claim(connection + 1, 1, || Ok(true)).is_err());
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    assert!(
        delivery
            .acknowledge(connection + 1, 1, true, false)
            .is_err()
    );
    delivery.acknowledge(connection, 1, true, false).unwrap();
    assert!(delivery.acknowledge(connection, 1, true, false).is_err());
    let mut provider = feedback();
    provider.session_id = None;
    provider.operation_id = Some("operation".into());
    provider.foreground_message = None;
    provider.kind = FeedbackKind::Error;
    provider.message = "Provider sign-in failed.".into();
    delivery.deliver(provider, || Ok(true)).unwrap();
    let InvokeResponseBody::Json(body) = received.recv().unwrap() else {
        panic!("expected provider JSON offer");
    };
    let offer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(offer["sessionId"].is_null());
    assert_eq!(offer["kind"], "error");
    assert!(delivery.claim(connection, 2, || Ok(true)).unwrap());
    delivery.acknowledge(connection, 2, true, false).unwrap();
    delivery.disconnect(connection).unwrap();
}

#[test]
fn history_uses_delivered_foreground_wording_but_native_fallback_keeps_identity() {
    let mut coordinator = FeedbackCoordinator::default();
    let (connection, _) = coordinator.connect_frontend().unwrap();
    let event = feedback();
    let Route::Foreground(first) = coordinator.accept(event.clone(), true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator
        .claim_frontend(connection, first.id, true)
        .unwrap();
    coordinator
        .acknowledge_frontend(connection, first.id, true, true)
        .unwrap();
    assert_eq!(coordinator.latest().unwrap().message, "Response finished.");
    let Route::Foreground(second) = coordinator.accept(event, true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator
        .claim_frontend(connection, second.id, true)
        .unwrap();
    let Acknowledgment::Native(fallback) = coordinator
        .acknowledge_frontend(connection, second.id, false, false)
        .unwrap()
    else {
        panic!("expected native fallback");
    };
    assert_eq!(
        fallback.feedback.message,
        "Session Example: Response finished."
    );
    assert_eq!(
        coordinator.latest().unwrap().message,
        fallback.feedback.message
    );
}

#[test]
fn background_completion_keeps_identity_after_focus_returns_during_sound() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let (started, playing) = mpsc::channel();
    let (release, released) = mpsc::channel();
    *delivery.sound.lock().unwrap() = Some(
        SoundWorker::start_with(move |_| {
            started.send(()).unwrap();
            released.recv().unwrap();
            Ok(())
        })
        .unwrap(),
    );
    let (sent, received) = mpsc::channel();
    delivery
        .connect(Channel::new(move |body| {
            sent.send(body).unwrap();
            Ok(())
        }))
        .unwrap();
    let foreground = Arc::new(AtomicBool::new(false));
    let current = Arc::clone(&foreground);
    let mut event = feedback();
    event.sound = true;
    delivery
        .deliver(event, move || Ok(current.load(Ordering::SeqCst)))
        .unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    foreground.store(true, Ordering::SeqCst);
    release.send(()).unwrap();
    let InvokeResponseBody::Json(body) = received.recv_timeout(POSITIVE_WAIT).unwrap() else {
        panic!("expected foreground offer");
    };
    let offer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(offer["foregroundMessage"].is_null());
    assert_eq!(offer["message"], "Session Example: Response finished.");
}

#[test]
fn stopped_responses_select_the_distinct_stop_sound() {
    let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let feedback = ConversationFeedback {
        kind: FeedbackKind::Stopped,
        session_id: Some("session".into()),
        session_label: None,
        operation_id: None,
        message: "Response stopped.".into(),
        foreground_message: None,
        completion: true,
        speech: false,
        sound: true,
        sound_order: SoundOrder::SoundFirst,
        sound_theme: String::new(),
    };
    assert_eq!(
        delivery.select_sound(&feedback).unwrap().wave,
        SoundCue::Stop.builtin()
    );
    assert_ne!(SoundCue::Stop.builtin(), SoundCue::Completion.builtin());
}

#[test]
fn interrupted_tools_select_a_distinct_sound() {
    let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let mut event = feedback();
    event.kind = FeedbackKind::ToolInterrupted;
    event.sound = true;
    event.sound_theme = String::new();
    assert_eq!(
        delivery.select_sound(&event).unwrap().wave,
        SoundCue::ToolInterrupted.builtin()
    );
    assert_ne!(
        SoundCue::ToolInterrupted.builtin(),
        SoundCue::Stop.builtin()
    );
}

#[test]
fn stopped_response_speech_follows_sound_and_uses_one_delivery_path() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let (started, playing) = mpsc::channel();
    let (release, released) = mpsc::channel();
    *delivery.sound.lock().unwrap() = Some(
        SoundWorker::start_with(move |_| {
            started.send(()).unwrap();
            released.recv().unwrap();
            Ok(())
        })
        .unwrap(),
    );
    let (spoken, speech) = mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            spoken.send(message.to_owned()).unwrap();
            Ok(SpeechDelivery::Delivered {
                reader: "test".into(),
            })
        })
        .unwrap(),
    );
    let (sent, offers) = mpsc::channel();
    let connection: u64 = delivery
        .connect(Channel::new(move |body| {
            sent.send(body).unwrap();
            Ok(())
        }))
        .unwrap()
        .parse()
        .unwrap();
    let mut event = feedback();
    event.kind = FeedbackKind::Stopped;
    event.message = "Session Example: Response stopped.".into();
    event.foreground_message = Some("Response stopped.".into());
    event.sound = true;
    delivery.deliver(event.clone(), || Ok(true)).unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    assert!(offers.try_recv().is_err());
    release.send(()).unwrap();
    let InvokeResponseBody::Json(body) = offers.recv_timeout(POSITIVE_WAIT).unwrap() else {
        panic!("expected foreground offer");
    };
    let offer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(offer["foregroundMessage"], "Response stopped.");
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    delivery.acknowledge(connection, 1, true, true).unwrap();
    assert!(speech.try_recv().is_err());

    delivery.deliver(event, || Ok(false)).unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    assert!(speech.try_recv().is_err());
    release.send(()).unwrap();
    assert_eq!(
        speech.recv_timeout(POSITIVE_WAIT).unwrap(),
        "Session Example: Response stopped."
    );
    assert!(offers.try_recv().is_err());
    assert!(speech.try_recv().is_err());
}

#[test]
fn sound_only_does_not_offer_or_record_speech() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let (played, received) = mpsc::channel();
    *delivery.sound.lock().unwrap() = Some(
        SoundWorker::start_with(move |_| {
            played.send(()).unwrap();
            Ok(())
        })
        .unwrap(),
    );
    let (offered, offers) = mpsc::channel();
    delivery
        .connect(Channel::new(move |body| {
            offered.send(body).unwrap();
            Ok(())
        }))
        .unwrap();
    let mut event = feedback();
    event.sound = true;
    event.speech = false;
    delivery
        .deliver(event, || panic!("foreground not needed"))
        .unwrap();
    received.recv_timeout(POSITIVE_WAIT).unwrap();
    assert!(offers.try_recv().is_err());
    assert!(delivery.lock().unwrap().coordinator.latest().is_none());
}

#[test]
fn repeating_uses_native_speech_without_replacing_history() {
    let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
    let (sent, received) = mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            sent.send(message.to_owned()).unwrap();
            Ok(SpeechDelivery::Delivered {
                reader: "test".into(),
            })
        })
        .unwrap(),
    );
    delivery.repeat_latest().unwrap();
    assert_eq!(
        received.recv_timeout(POSITIVE_WAIT).unwrap(),
        "No announcements yet."
    );
    delivery.remember("A notice".into(), None).unwrap();
    let before = delivery.latest().unwrap();
    delivery.repeat_latest().unwrap();
    assert_eq!(received.recv_timeout(POSITIVE_WAIT).unwrap(), "A notice");
    assert_eq!(delivery.latest().unwrap(), before);
}

#[test]
fn successful_delivery_clears_the_no_reader_warning_only() {
    let state = Arc::new(Mutex::new(StartupState::default()));
    state.lock().unwrap().warn("Another warning".into());
    let delivery = FeedbackDelivery::new(Arc::clone(&state));
    let (sent, received) = mpsc::channel();
    let worker_state = Arc::clone(&state);
    let mut count = 0;
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |_| {
            count += 1;
            sent.send(worker_state.lock().unwrap().snapshot().message)
                .unwrap();
            if count == 1 {
                Ok(SpeechDelivery::NoReader)
            } else {
                Ok(SpeechDelivery::Delivered {
                    reader: "test".into(),
                })
            }
        })
        .unwrap(),
    );
    for _ in 0..3 {
        delivery.repeat_latest().unwrap();
    }
    assert_eq!(
        received.recv_timeout(POSITIVE_WAIT).unwrap().as_deref(),
        Some("Another warning")
    );
    assert_eq!(
        received.recv_timeout(POSITIVE_WAIT).unwrap().as_deref(),
        Some("Another warning\nNo supported screen reader is available.")
    );
    assert_eq!(
        received.recv_timeout(POSITIVE_WAIT).unwrap().as_deref(),
        Some("Another warning")
    );
}
