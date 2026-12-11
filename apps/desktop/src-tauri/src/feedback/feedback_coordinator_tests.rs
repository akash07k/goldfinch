use super::*;

pub(super) fn feedback(message: &str) -> ConversationFeedback {
    ConversationFeedback {
        kind: FeedbackKind::Completion,
        session_id: Some("session".into()),
        session_label: None,
        operation_id: None,
        message: message.into(),
        foreground_message: None,
        completion: true,
        speech: true,
        sound: true,
        sound_order: SoundOrder::SoundFirst,
        sound_theme: String::new(),
    }
}

#[test]
fn focused_window_without_a_connected_frontend_uses_native_speech() {
    let mut coordinator = FeedbackCoordinator::default();
    let Route::Native(delivery) = coordinator.accept(feedback("ready"), true).unwrap() else {
        panic!("expected native delivery");
    };
    assert_eq!(delivery.feedback.message, "ready");
}

#[test]
fn focus_transitions_have_one_owner() {
    let mut coordinator = FeedbackCoordinator::default();
    coordinator.connect_frontend().unwrap();
    let Route::Foreground(first) = coordinator.accept(feedback("first"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    assert!(
        coordinator
            .acknowledge(first.id, DeliveryReport::Delivered)
            .is_err()
    );
    assert_eq!(
        coordinator.claim(first.id, Focus::Background).unwrap(),
        Claim::Native(first.clone())
    );
    assert!(coordinator.claim(first.id, Focus::Foreground).is_err());
    let Route::Foreground(second) = coordinator.accept(feedback("second"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    assert_eq!(
        coordinator.claim(second.id, Focus::Foreground).unwrap(),
        Claim::Granted
    );
    assert!(
        coordinator
            .acknowledge(second.id, DeliveryReport::Shortened)
            .is_err()
    );
    assert_eq!(
        coordinator
            .acknowledge(second.id, DeliveryReport::Undelivered)
            .unwrap(),
        Acknowledgment::Native(second.clone())
    );
    assert!(
        coordinator
            .acknowledge(second.id, DeliveryReport::Delivered)
            .is_err()
    );
    let Route::Native(third) = coordinator.accept(feedback("third"), false).unwrap() else {
        panic!("expected native delivery");
    };
    assert!(coordinator.claim(third.id, Focus::Foreground).is_err());
    assert_eq!(
        coordinator.latest().unwrap().message,
        third.feedback.message
    );
}

#[test]
fn disconnect_retries_only_unclaimed_offers() {
    let mut coordinator = FeedbackCoordinator::default();
    coordinator.connect_frontend().unwrap();
    let Route::Foreground(first) = coordinator.accept(feedback("first"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    let Route::Foreground(second) = coordinator.accept(feedback("second"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator.claim(second.id, Focus::Foreground).unwrap();
    assert_eq!(
        coordinator.frontend_disconnected(),
        vec![
            Interrupted::Native(first),
            Interrupted::Uncertain(second.clone())
        ]
    );
    assert!(
        coordinator
            .acknowledge(second.id, DeliveryReport::Delivered)
            .is_err()
    );
    assert_eq!(
        coordinator.latest().unwrap().message,
        second.feedback.message
    );
    assert_eq!(coordinator.uncertain().collect::<Vec<_>>(), vec![&second]);
    coordinator.accept(feedback("third"), false).unwrap();
    assert_eq!(coordinator.uncertain().collect::<Vec<_>>(), vec![&second]);
    assert_eq!(coordinator.frontend_disconnected(), Vec::new());
    assert_eq!(coordinator.uncertain().collect::<Vec<_>>(), vec![&second]);
}

#[test]
fn reconnect_retains_uncertain_claims_and_rejects_stale_frontend() {
    let mut coordinator = FeedbackCoordinator::default();
    let (old, interrupted) = coordinator.connect_frontend().unwrap();
    assert_eq!(interrupted, Vec::new());
    let Route::Foreground(claimed) = coordinator.accept(feedback("claimed"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    let Route::Foreground(offered) = coordinator.accept(feedback("offered"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator.claim_frontend(old, claimed.id, true).unwrap();
    let (current, interrupted) = coordinator.connect_frontend().unwrap();
    assert_ne!(old, current);
    assert_eq!(
        interrupted,
        vec![
            Interrupted::Uncertain(claimed.clone()),
            Interrupted::Native(offered)
        ]
    );
    let Route::Foreground(next) = coordinator.accept(feedback("next"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    assert!(coordinator.disconnect_frontend(old).is_err());
    assert!(coordinator.claim_frontend(old, next.id, true).is_err());
    assert!(
        coordinator
            .acknowledge_frontend(old, claimed.id, true, false)
            .is_err()
    );
    assert_eq!(
        coordinator.claim_frontend(current, next.id, true).unwrap(),
        Claim::Granted
    );
    assert_eq!(
        coordinator
            .acknowledge_frontend(current, next.id, true, false)
            .unwrap(),
        Acknowledgment::Delivered(next)
    );
    assert_eq!(coordinator.uncertain().collect::<Vec<_>>(), vec![&claimed]);
    assert_eq!(
        coordinator.disconnect_frontend(current).unwrap(),
        Vec::new()
    );
}

#[test]
fn failed_reconnect_keeps_the_existing_connection_and_claim() {
    let mut coordinator = FeedbackCoordinator::default();
    let (current, _) = coordinator.connect_frontend().unwrap();
    let Route::Foreground(delivery) = coordinator.accept(feedback("claimed"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator
        .claim_frontend(current, delivery.id, true)
        .unwrap();
    coordinator.next_frontend = u64::MAX;
    assert!(coordinator.connect_frontend().is_err());
    assert_eq!(
        coordinator
            .acknowledge_frontend(current, delivery.id, true, false)
            .unwrap(),
        Acknowledgment::Delivered(delivery)
    );
    assert!(coordinator.uncertain().next().is_none());
}

#[test]
fn invalid_acknowledgment_leaves_the_claim_available() {
    let mut coordinator = FeedbackCoordinator::default();
    let (frontend, _) = coordinator.connect_frontend().unwrap();
    let Route::Foreground(delivery) = coordinator.accept(feedback("claimed"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    assert_eq!(
        coordinator
            .claim_frontend(frontend, delivery.id, true)
            .unwrap(),
        Claim::Granted
    );
    assert!(
        coordinator
            .acknowledge_frontend(frontend, delivery.id, false, true)
            .is_err()
    );
    assert_eq!(
        coordinator
            .acknowledge_frontend(frontend, delivery.id, true, false)
            .unwrap(),
        Acknowledgment::Delivered(delivery)
    );
}

#[test]
fn focus_loss_moves_unclaimed_offers_without_waiting_for_the_webview() {
    let mut coordinator = FeedbackCoordinator::default();
    let (frontend, _) = coordinator.connect_frontend().unwrap();
    let Route::Foreground(first) = coordinator.accept(feedback("first"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    let Route::Foreground(second) = coordinator.accept(feedback("second"), true).unwrap() else {
        panic!("expected foreground offer");
    };
    coordinator.claim(second.id, Focus::Foreground).unwrap();
    assert_eq!(coordinator.foreground_lost(), vec![first.clone()]);
    assert!(coordinator.claim(first.id, Focus::Foreground).is_err());
    assert_eq!(
        coordinator
            .claim_frontend(frontend, first.id, true)
            .unwrap(),
        Claim::Unavailable
    );
    assert_eq!(
        coordinator
            .acknowledge(second.id, DeliveryReport::Undelivered)
            .unwrap(),
        Acknowledgment::Native(second)
    );
}

#[test]
fn speech_disabled_still_retains_feedback() {
    let mut coordinator = FeedbackCoordinator::default();
    let Route::Native(previous) = coordinator.accept(feedback("spoken"), false).unwrap() else {
        panic!("expected native delivery");
    };
    let mut event = feedback("input");
    event.speech = false;
    let Route::Stored(delivery) = coordinator.accept(event, true).unwrap() else {
        panic!("expected retained feedback");
    };
    assert_eq!(delivery.feedback.message, "input");
    assert_eq!(
        coordinator.latest().unwrap().message,
        previous.feedback.message
    );
}
