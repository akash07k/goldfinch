use super::{tests::feedback, *};

#[test]
fn delayed_foreground_write_does_not_replace_newer_native_feedback() {
    let mut coordinator = FeedbackCoordinator::default();
    let foreground = coordinator.next_sequence().unwrap();
    let native = coordinator.prepare(feedback("newer native"), None).unwrap();
    coordinator
        .remember_foreground_at(foreground, "older foreground".into(), None)
        .unwrap();
    assert_eq!(coordinator.latest().unwrap().id, native.id);
    assert_eq!(coordinator.latest().unwrap().message, "newer native");
}

#[test]
fn newer_foreground_write_replaces_native_feedback() {
    let mut coordinator = FeedbackCoordinator::default();
    coordinator.prepare(feedback("older native"), None).unwrap();
    let foreground = coordinator.next_sequence().unwrap();
    coordinator
        .remember_foreground_at(foreground, "newer foreground".into(), None)
        .unwrap();
    assert_eq!(coordinator.latest().unwrap().id, foreground);
    assert_eq!(coordinator.latest().unwrap().message, "newer foreground");
}

#[test]
fn foreground_write_rejects_an_unallocated_sequence() {
    let mut coordinator = FeedbackCoordinator::default();
    assert!(
        coordinator
            .remember_foreground_at(0, "test".into(), None)
            .is_err()
    );
    assert!(
        coordinator
            .remember_foreground_at(1, "test".into(), None)
            .is_err()
    );
    assert!(coordinator.latest().is_none());
}

#[test]
fn structured_details_match_frontend_shapes() {
    let fields = serde_json::json!({
        "title": "Usage",
        "fields": [{ "label": "Tokens", "value": "42" }]
    });
    let details: AnnouncementDetails = serde_json::from_value(fields.clone()).unwrap();
    assert_eq!(serde_json::to_value(details).unwrap(), fields);
    assert!(
        serde_json::from_value::<AnnouncementDetails>(serde_json::json!({
            "title": "Usage",
            "text": "Text",
            "fields": []
        }))
        .is_err()
    );
    let mut coordinator = FeedbackCoordinator::default();
    assert!(
        coordinator
            .remember_foreground(String::new(), None)
            .is_err()
    );
    assert_eq!(coordinator.latest(), None);
}

#[cfg(windows)]
#[test]
fn navigation_invalidates_old_document_writes() {
    let mut coordinator = FeedbackCoordinator::default();
    let document = coordinator.document();
    let id = coordinator.next_sequence().unwrap();
    coordinator.reset_document().unwrap();
    assert!(
        coordinator
            .remember_foreground_for_document(document, id, "old page".into(), None)
            .is_err()
    );
    assert!(coordinator.latest().is_none());
}
