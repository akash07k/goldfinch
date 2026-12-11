use super::super::{SpeechWorker, speech_tests};
use super::*;
use crate::startup_state::StartupState;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use windows_sys::Win32::{
    Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
    System::Memory::{
        CreateFileMappingW, FILE_MAP_READ, FILE_MAP_WRITE, MapViewOfFile, PAGE_READWRITE,
        UnmapViewOfFile,
    },
};

#[test]
fn repeat_checks_the_history_snapshot_and_uses_native_speech() {
    let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
    let (sent, received) = std::sync::mpsc::channel();
    *delivery.speech.lock().unwrap() = Some(
        SpeechWorker::start_for_test(move |message| {
            sent.send(message.to_owned()).unwrap();
            Ok(crate::speech_worker::SpeechDelivery::Delivered {
                reader: "test".into(),
            })
        })
        .unwrap(),
    );
    delivery.remember("Older".into(), None).unwrap();
    let document = delivery.sequence_document().unwrap();
    delivery.remember("Newer".into(), None).unwrap();
    assert!(!delivery.repeat_latest_if_current(document, 1).unwrap());
    assert!(received.try_recv().is_err());
    assert!(delivery.repeat_latest_if_current(document, 2).unwrap());
    assert_eq!(
        received
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap(),
        "Newer"
    );
    delivery.reset_sequence_document().unwrap();
    assert!(!delivery.repeat_latest_if_current(document, 2).unwrap());
    assert_eq!(delivery.latest().unwrap().unwrap().message, "Newer");
    delivery.repeat_unavailable().unwrap();
    assert_eq!(
        received
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap(),
        "Cannot repeat: announcement history may be incomplete."
    );
    assert_eq!(delivery.latest().unwrap().unwrap().message, "Newer");
}

#[test]
fn shared_foreground_sequences_order_history_and_expire_on_navigation() {
    let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
    // SAFETY: An anonymous page-file mapping requires no file or security attributes.
    let handle = unsafe {
        CreateFileMappingW(
            INVALID_HANDLE_VALUE,
            std::ptr::null(),
            PAGE_READWRITE,
            0,
            u32::try_from(size_of::<u64>()).expect("counter size must fit in u32"),
            std::ptr::null(),
        )
    };
    assert!(!handle.is_null());
    // SAFETY: This fresh mapping is writable, sufficiently large, and not yet shared.
    let shared = unsafe { SharedCounter::map_new(handle) }.unwrap();
    let document = delivery.sequence_document().unwrap();
    delivery.install_sequence(document, shared).unwrap();
    // SAFETY: The live handle identifies a writable mapping of the requested size.
    let view = unsafe {
        MapViewOfFile(
            handle,
            FILE_MAP_READ | FILE_MAP_WRITE,
            0,
            0,
            size_of::<u64>(),
        )
    };
    assert!(!view.Value.is_null());
    // SAFETY: This closes the valid mapping handle once; both views remain mapped.
    let closed = unsafe { CloseHandle(handle) };
    assert_ne!(closed, 0);
    // SAFETY: The mapped and aligned view holds the initialized atomic until unmapping.
    let counter = unsafe { &*view.Value.cast::<AtomicU64>() };
    let old = counter.fetch_add(1, Ordering::SeqCst) + 1;
    let native = delivery
        .lock()
        .unwrap()
        .coordinator
        .prepare(speech_tests::feedback(), None)
        .unwrap();
    delivery
        .remember_ordered(document, old, "Older foreground".into(), None)
        .unwrap();
    assert_eq!(delivery.latest().unwrap().unwrap().id, native.id);
    let newer = counter.fetch_add(1, Ordering::SeqCst) + 1;
    delivery
        .remember_ordered(document, newer, "Newer foreground".into(), None)
        .unwrap();
    assert_eq!(
        delivery.latest().unwrap().unwrap().message,
        "Newer foreground"
    );
    delivery.reset_sequence_document().unwrap();
    assert!(
        delivery
            .remember_ordered(document, newer, "Old document".into(), None)
            .is_err()
    );
    // SAFETY: The view is still mapped and the counter reference is no longer used.
    let unmapped = unsafe { UnmapViewOfFile(view) };
    assert_ne!(unmapped, 0);
}
