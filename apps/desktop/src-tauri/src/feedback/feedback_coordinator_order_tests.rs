use super::{tests::feedback, *};

#[test]
fn acknowledgment_does_not_replace_a_newer_event() {
    let mut coordinator = FeedbackCoordinator::default();
    coordinator.connect_frontend().unwrap();
    let mut event = feedback("first");
    event.foreground_message = Some("short".into());
    let Route::Foreground(first) = coordinator.accept(event, true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator.claim(first.id, Focus::Foreground).unwrap();
    let Route::Native(second) = coordinator.accept(feedback("second"), false).unwrap() else {
        panic!("expected native delivery");
    };
    assert_eq!(
        coordinator
            .acknowledge(first.id, DeliveryReport::Shortened)
            .unwrap(),
        Acknowledgment::Delivered(first)
    );
    assert_eq!(
        coordinator.latest().unwrap().message,
        second.feedback.message
    );
}

#[test]
fn delayed_sound_does_not_change_announcement_acceptance_order() {
    let mut coordinator = FeedbackCoordinator::default();
    let first = coordinator.prepare(feedback("first"), None).unwrap();
    coordinator.accept(feedback("second"), false).unwrap();
    assert!(matches!(
        coordinator.route(first, Focus::Background),
        Route::Native(_)
    ));
    assert_eq!(coordinator.latest().unwrap().message, "second");
}

#[test]
fn foreground_history_and_native_events_share_acceptance_order() {
    let mut coordinator = FeedbackCoordinator::default();
    coordinator.connect_frontend().unwrap();
    let Route::Foreground(first) = coordinator.accept(feedback("first"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator.claim(first.id, Focus::Foreground).unwrap();
    let details = AnnouncementDetails::Text {
        title: "Status".into(),
        text: "Details".into(),
    };
    coordinator
        .remember_foreground("Status".into(), Some(details.clone()))
        .unwrap();
    coordinator
        .acknowledge(first.id, DeliveryReport::Delivered)
        .unwrap();
    let latest = coordinator.latest().unwrap();
    assert!(latest.id > first.id);
    assert_eq!(latest.message, "Status");
    assert_eq!(latest.details, Some(details));
    let Route::Native(newest) = coordinator.accept(feedback("newest"), false).unwrap() else {
        panic!("expected native delivery");
    };
    assert_eq!(coordinator.latest().unwrap().id, newest.id);
    assert!(coordinator.latest().unwrap().details.is_none());
}
