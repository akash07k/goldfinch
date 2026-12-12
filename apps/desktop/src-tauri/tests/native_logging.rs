//! Tests for native and `WebView` logging and rotation.
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use app_lib::native_logging::{DebugLogging, native_log_builder};
use log::{Level, Log, Record};
use tauri::test::mock_app;

#[path = "common/temp.rs"]
mod temp;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "goldfinch-native-logging-test-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after the Unix epoch")
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = temp::root().join(name);
        fs::create_dir(&path).expect("create logging fixture");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove logging fixture");
    }
}

#[test]
fn selected_target_receives_native_and_webview_logs_and_debug_changes() {
    let fixture = Fixture::new();
    let app = mock_app();
    let (builder, debug) = native_log_builder(fixture.path(), DebugLogging::Disabled);
    let (_, _, logger) = builder.split(app.handle()).unwrap();

    logger.log(
        &Record::builder()
            .level(Level::Debug)
            .args(format_args!("hidden"))
            .build(),
    );
    logger.log(
        &Record::builder()
            .level(Level::Info)
            .target("goldfinch::native")
            .args(format_args!("native ready"))
            .build(),
    );
    logger.log(
        &Record::builder()
            .level(Level::Error)
            .target("webview")
            .args(format_args!("frontend error"))
            .build(),
    );
    debug.store(true, Ordering::Relaxed);
    logger.log(
        &Record::builder()
            .level(Level::Debug)
            .args(format_args!("visible"))
            .build(),
    );
    logger.flush();

    let content = fs::read_to_string(fixture.path().join("native.log")).unwrap();
    assert!(content.contains("native ready"));
    assert!(content.contains("frontend error"));
    assert!(content.contains("visible"));
    assert!(!content.contains("hidden"));
}

#[test]
fn native_rotation_is_bounded() {
    let fixture = Fixture::new();
    let app = mock_app();
    let (builder, _) = native_log_builder(fixture.path(), DebugLogging::Disabled);
    let (_, _, logger) = builder.split(app.handle()).unwrap();
    let message = "x".repeat(900);
    for _ in 0..4000 {
        logger.log(
            &Record::builder()
                .level(Level::Info)
                .args(format_args!("{message}"))
                .build(),
        );
    }
    logger.flush();

    let files: Vec<_> = fs::read_dir(fixture.path())
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(files.len() > 1);
    assert!(files.len() <= 3);
    for file in files {
        assert!(file.metadata().unwrap().len() <= 3 * 1024 * 1024);
    }
}

#[test]
fn oversized_native_entry_stays_within_the_file_size_limit() {
    let fixture = Fixture::new();
    let app = mock_app();
    let (builder, _) = native_log_builder(fixture.path(), DebugLogging::Disabled);
    let (_, _, logger) = builder.split(app.handle()).unwrap();
    let message = "\u{1f426}".repeat(2 * 1024 * 1024);
    logger.log(
        &Record::builder()
            .level(Level::Error)
            .args(format_args!("{message}"))
            .build(),
    );
    logger.flush();

    let active = fs::read_to_string(fixture.path().join("native.log")).unwrap();
    assert!(active.contains("ERROR"));
    assert!(active.contains("[log entry truncated]"));
    for file in fs::read_dir(fixture.path()).unwrap() {
        assert!(file.unwrap().metadata().unwrap().len() <= 3 * 1024 * 1024);
    }
}

#[test]
fn reports_failure_to_open_the_log_target() {
    let fixture = Fixture::new();
    let path = fixture.path().join("not-a-directory");
    fs::write(&path, "keep").unwrap();
    let app = mock_app();
    let (builder, _) = native_log_builder(&path, DebugLogging::Disabled);
    assert!(builder.split(app.handle()).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "keep");
}

#[test]
fn debug_logging_can_be_enabled_initially() {
    let fixture = Fixture::new();
    let app = mock_app();
    let (builder, debug) = native_log_builder(fixture.path(), DebugLogging::Enabled);
    let (_, _, logger) = builder.split(app.handle()).unwrap();

    logger.log(
        &Record::builder()
            .level(Level::Debug)
            .args(format_args!("initial debug"))
            .build(),
    );
    logger.flush();

    assert!(debug.load(Ordering::Relaxed));
    let content = fs::read_to_string(fixture.path().join("native.log")).unwrap();
    assert!(content.contains("initial debug"));
}
