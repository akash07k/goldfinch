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
use crate::feedback_coordinator::{FeedbackKind, SoundOrder};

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
    playing.recv_timeout(Duration::from_secs(2)).unwrap();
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
    assert!(check.recv_timeout(Duration::from_secs(2)).unwrap());
    let InvokeResponseBody::Json(body) = second_received
        .recv_timeout(Duration::from_secs(2))
        .unwrap()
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
    playing.recv_timeout(Duration::from_secs(2)).unwrap();
    received.recv_timeout(Duration::from_secs(2)).unwrap();
    release.send(()).unwrap();
}
