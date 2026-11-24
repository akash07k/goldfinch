use std::{
    sync::{Arc, Mutex, mpsc},
    time::Duration,
};

use super::{
    FeedbackDelivery, SoundThemes, SoundWorker, SpeechWorker, StartupState, speech_tests::feedback,
};
use crate::speech_worker::SpeechDelivery;
use tauri::ipc::{Channel, InvokeResponseBody};

type FeedbackFixture = (
    Arc<FeedbackDelivery>,
    Arc<Mutex<Option<String>>>,
    mpsc::Receiver<InvokeResponseBody>,
    u64,
);

fn fixture() -> FeedbackFixture {
    let remote = Arc::new(Mutex::new(None));
    let delivery = Arc::new(FeedbackDelivery::with_connection(
        Arc::new(Mutex::new(StartupState::default())),
        Arc::clone(&remote),
    ));
    let (sent, received) = mpsc::channel();
    let connection = delivery
        .connect(Channel::new(move |body| {
            sent.send(body).unwrap();
            Ok(())
        }))
        .unwrap()
        .parse()
        .unwrap();
    delivery
        .update_session_name("session".into(), Some("Example".into()))
        .unwrap();
    (delivery, remote, received, connection)
}

fn hold_sound(delivery: &FeedbackDelivery) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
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
    (playing, release)
}

fn offer(received: &mpsc::Receiver<InvokeResponseBody>) -> serde_json::Value {
    let InvokeResponseBody::Json(body) = received.recv_timeout(Duration::from_secs(2)).unwrap()
    else {
        panic!("expected foreground offer");
    };
    serde_json::from_str(&body).unwrap()
}

#[test]
fn delayed_local_feedback_uses_latest_name_and_remote_selection_then_native_fallback() {
    let (delivery, remote, received, connection) = fixture();
    let (playing, release) = hold_sound(&delivery);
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
    let mut event = feedback();
    event.session_label = Some("Example".into());
    event.sound = true;
    delivery.deliver(event, || Ok(true)).unwrap();
    playing.recv_timeout(Duration::from_secs(2)).unwrap();
    delivery
        .update_session_name("session".into(), Some("Renamed: session".into()))
        .unwrap();
    *remote.lock().unwrap() = Some("http://remote".into());
    release.send(()).unwrap();
    let offer = offer(&received);
    assert_eq!(
        offer["message"],
        "Local: Session Renamed: session: Response finished."
    );
    assert!(offer["foregroundMessage"].is_null());
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    *remote.lock().unwrap() = None;
    delivery
        .update_session_name("session".into(), Some("Final".into()))
        .unwrap();
    delivery.acknowledge(connection, 1, false, false).unwrap();
    assert_eq!(
        speech.recv_timeout(Duration::from_secs(2)).unwrap(),
        "Session Final: Response finished."
    );
    assert!(speech.try_recv().is_err());
}

#[test]
fn delayed_remote_to_local_and_repeat_reassess_local_identity() {
    let (delivery, remote, received, connection) = fixture();
    *remote.lock().unwrap() = Some("http://remote".into());
    let (playing, release) = hold_sound(&delivery);
    let mut event = feedback();
    event.session_label = Some("Example".into());
    event.sound = true;
    delivery.deliver(event, || Ok(true)).unwrap();
    playing.recv_timeout(Duration::from_secs(2)).unwrap();
    *remote.lock().unwrap() = None;
    delivery
        .update_session_name("session".into(), Some("Renamed".into()))
        .unwrap();
    release.send(()).unwrap();
    let offer = offer(&received);
    assert_eq!(offer["message"], "Session Renamed: Response finished.");
    assert_eq!(offer["foregroundMessage"], "Response finished.");
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    delivery.acknowledge(connection, 1, true, true).unwrap();
    assert_eq!(
        delivery.latest().unwrap().unwrap().message,
        "Response finished."
    );
    *remote.lock().unwrap() = Some("http://remote".into());
    assert_eq!(
        delivery.latest().unwrap().unwrap().message,
        "Local: Session Renamed: Response finished."
    );
    let before = delivery.latest().unwrap();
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
    delivery.repeat_latest().unwrap();
    assert_eq!(
        speech.recv_timeout(Duration::from_secs(2)).unwrap(),
        "Local: Session Renamed: Response finished."
    );
    assert_eq!(delivery.latest().unwrap(), before);
}

#[test]
fn removed_session_is_not_shortened_or_rendered_with_its_old_name() {
    let (delivery, _remote, received, _) = fixture();
    let (playing, release) = hold_sound(&delivery);
    let mut event = feedback();
    event.session_label = Some("Example".into());
    event.sound = true;
    delivery.deliver(event, || Ok(true)).unwrap();
    playing.recv_timeout(Duration::from_secs(2)).unwrap();
    delivery
        .update_session_name("session".into(), None)
        .unwrap();
    release.send(()).unwrap();
    let offer = offer(&received);
    assert_eq!(
        offer["message"],
        "Session Unavailable session: Response finished."
    );
    assert!(offer["foregroundMessage"].is_null());
}

#[test]
fn old_attempt_never_uses_a_new_attempts_same_id_name_or_replaces_newer_history() {
    let (delivery, _remote, received, _) = fixture();
    let (playing, release) = hold_sound(&delivery);
    let mut event = feedback();
    event.session_label = Some("Example".into());
    event.sound = true;
    delivery.deliver(event, || Ok(true)).unwrap();
    playing.recv_timeout(Duration::from_secs(2)).unwrap();
    delivery.reset_session_names().unwrap();
    delivery
        .update_session_name("session".into(), Some("Different attempt".into()))
        .unwrap();
    delivery.remember("A newer notice".into(), None).unwrap();
    release.send(()).unwrap();
    let offer = offer(&received);
    assert_eq!(
        offer["message"],
        "Session Unavailable session: Response finished."
    );
    assert!(offer["foregroundMessage"].is_null());
    assert_eq!(
        delivery.latest().unwrap().unwrap().message,
        "A newer notice"
    );
}

#[test]
fn failed_connection_lookup_does_not_leave_an_unoffered_delivery_pending() {
    let (delivery, remote, received, connection) = fixture();
    let _ = std::thread::spawn(move || {
        let _guard = remote.lock().unwrap();
        panic!("poison test connection");
    })
    .join();
    assert!(delivery.deliver(feedback(), || Ok(true)).is_err());
    assert!(received.try_recv().is_err());
    assert!(!delivery.claim(connection, 1, || Ok(true)).unwrap());
}
