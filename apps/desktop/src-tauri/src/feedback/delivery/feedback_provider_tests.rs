use std::sync::{Arc, Mutex, mpsc};

use tauri::ipc::Channel;

use super::super::{
    ConversationFeedback, FeedbackDelivery, FeedbackKind, SoundOrder, SpeechWorker,
};
use crate::{
    speech_worker::SpeechDelivery, startup_state::StartupState, test_deadlines::POSITIVE_WAIT,
};

fn provider(id: &str) -> ConversationFeedback {
    ConversationFeedback {
        kind: FeedbackKind::Completion,
        session_id: None,
        session_label: None,
        operation_id: Some(id.into()),
        message: id.into(),
        foreground_message: None,
        completion: true,
        speech: true,
        sound: false,
        sound_order: SoundOrder::Simultaneous,
        sound_theme: String::new(),
    }
}

fn service() -> Arc<FeedbackDelivery> {
    Arc::new(FeedbackDelivery::new(Arc::new(Mutex::new(
        StartupState::default(),
    ))))
}

#[test]
fn foreground_is_recorded_only_after_a_confirmed_toast() {
    let delivery = service();
    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    delivery.deliver(provider("first"), || Ok(true)).unwrap();
    assert!(!delivery.provider_presented("first").unwrap());
    assert!(delivery.claim(connection, 1, || Ok(true)).unwrap());
    assert!(!delivery.provider_presented("first").unwrap());
    delivery.acknowledge(connection, 1, true, false).unwrap();
    assert!(delivery.provider_presented("first").unwrap());
    let mut silent = provider("silent");
    silent.speech = false;
    delivery.deliver(silent, || Ok(true)).unwrap();
    assert!(!delivery.provider_presented("silent").unwrap());
    delivery
        .deliver(provider("uncertain"), || Ok(true))
        .unwrap();
    assert!(delivery.claim(connection, 3, || Ok(true)).unwrap());
    delivery.disconnect(connection).unwrap();
    assert!(!delivery.provider_presented("uncertain").unwrap());
}

#[test]
fn speech_success_is_recorded_but_missing_reader_and_failure_are_not() {
    let delivery = service();
    let (sent, received) = mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            sent.send(message.to_owned()).unwrap();
            match message {
                "missing" => Ok(SpeechDelivery::NoReader),
                "failed" => Err("fixture error".into()),
                _ => Ok(SpeechDelivery::Delivered {
                    reader: "fixture".into(),
                }),
            }
        })
        .unwrap(),
    );
    for id in ["success", "missing", "failed"] {
        delivery.deliver(provider(id), || Ok(false)).unwrap();
    }
    delivery.speak("barrier".into(), None).unwrap();
    for _ in 0..4 {
        received.recv_timeout(POSITIVE_WAIT).unwrap();
    }
    assert!(delivery.provider_presented("success").unwrap());
    assert!(!delivery.provider_presented("missing").unwrap());
    assert!(!delivery.provider_presented("failed").unwrap());
}

#[test]
fn muting_drops_queued_progress_without_interrupting_inflight_speech() {
    let delivery = service();
    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    let (started, playing) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let (spoken, received) = mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            if message == "in-flight" {
                started.send(()).unwrap();
                released.recv_timeout(POSITIVE_WAIT).unwrap();
            }
            spoken.send(message.to_owned()).unwrap();
            Ok(SpeechDelivery::Delivered {
                reader: "fixture".into(),
            })
        })
        .unwrap(),
    );
    delivery.speak("in-flight".into(), None).unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    let mut progress = provider("progress");
    progress.kind = FeedbackKind::Thinking;
    progress.completion = false;
    progress.session_id = Some("session".into());
    progress.session_label = Some("Session".into());
    progress.operation_id = None;
    delivery.deliver(progress, || Ok(false)).unwrap();
    delivery
        .set_progress_speech_muted(connection, true)
        .unwrap();
    delivery
        .set_progress_speech_muted(connection, false)
        .unwrap();
    release.send(()).unwrap();
    delivery.speak("barrier".into(), None).unwrap();
    assert_eq!(received.recv_timeout(POSITIVE_WAIT).unwrap(), "in-flight");
    assert_eq!(received.recv_timeout(POSITIVE_WAIT).unwrap(), "barrier");
    assert!(received.try_recv().is_err());
}

#[test]
fn successful_speech_clears_failed_speech_warnings_without_clearing_other_warnings() {
    let delivery = service();
    delivery
        .state
        .lock()
        .unwrap()
        .warn("Unrelated warning".into());
    let (sent, received) = mpsc::channel();
    let state = Arc::clone(&delivery.state);
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| match message {
            "failure" => Err("fixture error".into()),
            "inspect" => {
                sent.send(state.lock().unwrap().snapshot().warnings)
                    .unwrap();
                Ok(SpeechDelivery::NoReader)
            }
            _ => Ok(SpeechDelivery::Delivered {
                reader: "fixture".into(),
            }),
        })
        .unwrap(),
    );
    delivery.speak("failure".into(), None).unwrap();
    delivery.speak("inspect".into(), None).unwrap();
    assert_eq!(
        received.recv_timeout(POSITIVE_WAIT).unwrap(),
        ["Unrelated warning", "Native speech failed: fixture error"]
    );
    delivery.speak("success".into(), None).unwrap();
    delivery.speak("inspect".into(), None).unwrap();
    assert_eq!(
        received.recv_timeout(POSITIVE_WAIT).unwrap(),
        ["Unrelated warning"]
    );
}

#[test]
fn delayed_speech_does_not_replace_a_newer_confirmed_toast() {
    let delivery = service();
    let (started, playing) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let (done, finished) = mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            if message == "old" {
                started.send(()).unwrap();
                released.recv().unwrap();
            } else {
                done.send(()).unwrap();
            }
            Ok(SpeechDelivery::Delivered {
                reader: "fixture".into(),
            })
        })
        .unwrap(),
    );
    let connection: u64 = delivery
        .connect(Channel::new(|_| Ok(())))
        .unwrap()
        .parse()
        .unwrap();
    delivery.deliver(provider("old"), || Ok(false)).unwrap();
    playing.recv_timeout(POSITIVE_WAIT).unwrap();
    delivery.deliver(provider("new"), || Ok(true)).unwrap();
    assert!(delivery.claim(connection, 2, || Ok(true)).unwrap());
    delivery.acknowledge(connection, 2, true, false).unwrap();
    release.send(()).unwrap();
    delivery.speak("barrier".into(), None).unwrap();
    finished.recv_timeout(POSITIVE_WAIT).unwrap();
    assert!(delivery.provider_presented("new").unwrap());
    assert!(!delivery.provider_presented("old").unwrap());
}
