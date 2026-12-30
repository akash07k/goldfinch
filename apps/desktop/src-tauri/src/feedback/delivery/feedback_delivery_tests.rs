use std::{
    fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tauri::ipc::InvokeResponseBody;

use super::*;
use crate::control_message::FeedbackMute;
use crate::feedback_coordinator::{FeedbackKind, SoundOrder};
use crate::test_deadlines::POSITIVE_WAIT;

fn feedback() -> ConversationFeedback {
    ConversationFeedback {
        kind: FeedbackKind::Completion,
        session_id: Some("session".into()),
        session_label: None,
        operation_id: None,
        message: "Finished".into(),
        foreground_message: None,
        completion: true,
        speech: true,
        sound: false,
        sound_order: SoundOrder::SoundFirst,
        sound_theme: String::new(),
    }
}

#[test]
fn startup_mute_is_applied_before_delivery_and_does_not_override_an_active_frontend() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    delivery
        .initialize_mute(FeedbackMute {
            sound: true,
            progress_speech: true,
        })
        .unwrap();
    let mut progress = feedback();
    progress.kind = FeedbackKind::Thinking;
    progress.sound = true;
    delivery.deliver(progress, || Ok(false)).unwrap();
    assert!(delivery.sound.lock().unwrap().is_none());
    assert!(delivery.speech.lock().unwrap().is_none());

    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    delivery
        .set_sound_muted(connection, false, || Ok(true))
        .unwrap();
    delivery
        .set_progress_speech_muted(connection, false)
        .unwrap();
    delivery
        .initialize_mute(FeedbackMute {
            sound: true,
            progress_speech: true,
        })
        .unwrap();
    let state = delivery.lock().unwrap();
    assert!(!state.sound_muted);
    assert!(!state.progress_speech_muted);
}

#[test]
fn startup_mute_applies_to_a_connection_that_has_not_synchronized_yet() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    delivery
        .set_sound_muted(connection, false, || Ok(true))
        .unwrap();
    delivery
        .initialize_mute(FeedbackMute {
            sound: true,
            progress_speech: true,
        })
        .unwrap();
    let state = delivery.lock().unwrap();
    assert!(!state.sound_muted);
    assert!(state.progress_speech_muted);
}

#[test]
fn muting_discards_offered_progress_and_claimed_progress_can_be_suppressed() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    let mut progress = feedback();
    progress.kind = FeedbackKind::Thinking;
    delivery.deliver(progress.clone(), || Ok(true)).unwrap();
    delivery
        .set_progress_speech_muted(connection, true)
        .unwrap();
    delivery
        .set_progress_speech_muted(connection, false)
        .unwrap();
    assert!(!delivery.claim(connection, 1, || Ok(true)).unwrap());

    delivery.deliver(progress, || Ok(true)).unwrap();
    assert!(delivery.claim(connection, 2, || Ok(true)).unwrap());
    delivery.suppress_progress(connection, 2).unwrap();
    assert!(delivery.acknowledge(connection, 2, true, false).is_err());

    delivery.deliver(feedback(), || Ok(true)).unwrap();
    assert!(delivery.claim(connection, 3, || Ok(true)).unwrap());
    assert!(delivery.suppress_progress(connection, 3).is_err());
    delivery.acknowledge(connection, 3, true, false).unwrap();
}

#[test]
fn navigation_retains_claimed_feedback_without_replaying_it() {
    let state = Arc::new(Mutex::new(StartupState::default()));
    let delivery = Arc::new(FeedbackDelivery::new(Arc::clone(&state)));
    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    delivery.deliver(feedback(), || Ok(true)).unwrap();
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    delivery.disconnect_current().unwrap();
    assert_eq!(
        state.lock().unwrap().snapshot().message.as_deref(),
        Some("The delivery of feedback 1 is uncertain; it was not repeated.")
    );
    assert!(delivery.acknowledge(connection, 1, true, false).is_err());
    let guard = delivery.lock().unwrap();
    assert_eq!(guard.coordinator.uncertain().count(), 1);
    assert!(guard.channel.is_none());
}

#[test]
fn shared_history_preserves_details_and_hides_internal_sequence() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    delivery.connect(Channel::new(|_| Ok(()))).unwrap();
    delivery.deliver(feedback(), || Ok(true)).unwrap();
    let details = AnnouncementDetails::Text {
        title: "Status".into(),
        text: "Working".into(),
    };
    delivery
        .remember("Working".into(), Some(details.clone()))
        .unwrap();
    let latest = delivery.latest().unwrap().unwrap();
    assert_eq!(latest.message, "Working");
    assert_eq!(latest.details, Some(details));
    let serialized = serde_json::to_value(latest).unwrap();
    assert!(serialized.get("id").is_none());
    assert_eq!(serialized["details"]["text"], "Working");
    assert!(delivery.remember(String::new(), None).is_err());
}

#[test]
fn sound_initialization_is_not_repeated_on_backend_retry() {
    let root = crate::test_temp::root().join(format!(
        "goldfinch-feedback-themes-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
    delivery.initialize_sounds(&root, &root.join("bundled"));
    fs::create_dir_all(root.join("sounds").join("New")).unwrap();
    delivery.initialize_sounds(&root, &root.join("bundled"));
    let mut event = feedback();
    event.sound_theme = "New".into();
    assert!(delivery.select_sound(&event).unwrap().warning.is_some());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn sound_first_waits_then_routes_to_the_current_connection_even_on_failure() {
    let state = Arc::new(Mutex::new(StartupState::default()));
    let delivery = Arc::new(FeedbackDelivery::new(Arc::clone(&state)));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let (started, playing) = mpsc::channel();
    let (release, released) = mpsc::channel();
    *delivery.sound.lock().unwrap() = Some(
        SoundWorker::start_with(move |_| {
            started.send(()).unwrap();
            released.recv().unwrap();
            Err("device unavailable".into())
        })
        .unwrap(),
    );
    let (first_sent, first_received) = mpsc::channel();
    delivery
        .connect(Channel::new(move |body| {
            first_sent.send(body).unwrap();
            Ok(())
        }))
        .unwrap();
    let mut event = feedback();
    event.sound = true;
    let foreground = Arc::new(AtomicBool::new(false));
    let observed_foreground = Arc::clone(&foreground);
    let (checked, check) = mpsc::channel();
    delivery
        .deliver(event, move || {
            checked
                .send(observed_foreground.load(Ordering::SeqCst))
                .unwrap();
            Ok(true)
        })
        .unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    assert!(
        first_received
            .recv_timeout(Duration::from_millis(50))
            .is_err()
    );
    delivery.disconnect_current().unwrap();
    let (second_sent, second_received) = mpsc::channel();
    let connection = delivery
        .connect(Channel::new(move |body| {
            second_sent.send(body).unwrap();
            Ok(())
        }))
        .unwrap();
    foreground.store(true, Ordering::SeqCst);
    release.send(()).unwrap();
    assert!(check.recv_timeout(POSITIVE_WAIT).unwrap());
    let InvokeResponseBody::Json(body) = second_received.recv_timeout(POSITIVE_WAIT).unwrap()
    else {
        panic!("expected JSON offer");
    };
    let offer: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(offer["connection"], connection);
    assert_eq!(offer["message"], "Finished");
    assert_eq!(
        state.lock().unwrap().snapshot().message.as_deref(),
        Some("Cannot play feedback sound: device unavailable")
    );
    assert!(first_received.try_recv().is_err());
}

#[test]
fn simultaneous_speech_does_not_wait_for_sound() {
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
    let mut event = feedback();
    event.sound = true;
    event.sound_order = SoundOrder::Simultaneous;
    delivery.deliver(event, || Ok(true)).unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    received.recv_timeout(POSITIVE_WAIT).unwrap();
    release.send(()).unwrap();
}

#[test]
fn muting_drops_queued_sounds_but_keeps_current_playback_and_speech() {
    let delivery = Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))));
    assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
    let (started, playing) = mpsc::channel();
    let (release, released) = mpsc::channel();
    *delivery.sound.lock().unwrap() = Some(
        SoundWorker::start_with(move |_| {
            started.send(()).unwrap();
            released.recv_timeout(POSITIVE_WAIT).unwrap();
            Ok(())
        })
        .unwrap(),
    );
    let (offered, received) = mpsc::channel();
    let connection: u64 = delivery
        .connect(Channel::new(move |body| {
            offered.send(body).unwrap();
            Ok(())
        }))
        .unwrap()
        .parse()
        .unwrap();
    let mut event = feedback();
    event.sound = true;
    delivery.deliver(event.clone(), || Ok(true)).unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    delivery.deliver(event, || Ok(true)).unwrap();
    delivery
        .set_sound_muted(connection, true, || Ok(true))
        .unwrap();
    delivery
        .set_sound_muted(connection, false, || Ok(true))
        .unwrap();
    release.send(()).unwrap();
    received.recv_timeout(POSITIVE_WAIT).unwrap();
    received.recv_timeout(POSITIVE_WAIT).unwrap();
    assert!(playing.try_recv().is_err());
}
