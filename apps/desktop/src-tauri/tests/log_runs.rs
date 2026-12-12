//! Tests for native log-run creation and retention.
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use app_lib::log_runs::create_log_run;

#[path = "common/temp.rs"]
mod temp;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "goldfinch-log-test-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after the Unix epoch")
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = temp::root().join(name);
        fs::create_dir(&path).expect("create log-run fixture");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove log-run fixture");
    }
}

#[test]
fn creates_an_owned_run_and_retains_it_plus_nine_previous_runs() {
    let fixture = Fixture::new();
    let logs = fixture.path().join("logs");
    fs::create_dir(&logs).unwrap();
    for index in 0..12 {
        let run = logs.join(format!("run-{index:020}-{:010}", 1));
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
        fs::write(run.join("native.log"), "old log").unwrap();
    }
    let unrelated = logs.join("notes.txt");
    fs::write(&unrelated, "keep").unwrap();
    let unowned = logs.join(format!("run-{:020}-{:010}", 0, 2));
    fs::create_dir(&unowned).unwrap();
    fs::write(unowned.join("keep.txt"), "keep").unwrap();
    let future = logs.join(format!("run-{}-{:010}", "9".repeat(20), 1));
    fs::create_dir(&future).unwrap();
    fs::write(future.join(".goldfinch-run"), "").unwrap();

    let run = create_log_run(fixture.path()).unwrap();

    assert!(run.directory.join(".goldfinch-run").is_file());
    assert_eq!(run.directory.file_name().unwrap(), run.id.as_str());
    for index in 0..12 {
        let path = logs.join(format!("run-{index:020}-{:010}", 1));
        assert_eq!(path.exists(), index >= 4, "run {index}");
    }
    assert!(future.is_dir());
    assert_eq!(fs::read_to_string(unrelated).unwrap(), "keep");
    assert_eq!(
        fs::read_to_string(unowned.join("keep.txt")).unwrap(),
        "keep"
    );
}

#[test]
fn reports_a_logs_root_that_cannot_be_created() {
    let fixture = Fixture::new();
    fs::write(fixture.path().join("logs"), "keep").unwrap();
    assert!(create_log_run(fixture.path()).is_err());
    assert_eq!(
        fs::read_to_string(fixture.path().join("logs")).unwrap(),
        "keep"
    );
}

#[cfg(windows)]
#[test]
fn reports_failure_to_remove_an_old_run() {
    use std::os::windows::fs::OpenOptionsExt;

    let fixture = Fixture::new();
    let logs = fixture.path().join("logs");
    fs::create_dir(&logs).unwrap();
    for index in 0..10 {
        let run = logs.join(format!("run-{index:020}-{:010}", 1));
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
    }

    let old_log = logs
        .join(format!("run-{:020}-{:010}", 0, 1))
        .join("native.log");
    fs::write(&old_log, "keep").unwrap();
    let locked = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&old_log)
        .unwrap();

    let result = create_log_run(fixture.path());
    drop(locked);

    let error = result.expect_err("old run removal should fail");
    assert!(error.to_string().contains("Cannot remove old log run"));
    assert!(old_log.parent().unwrap().join(".goldfinch-run").is_file());
    assert_eq!(fs::read_to_string(&old_log).unwrap(), "keep");
    create_log_run(fixture.path()).unwrap();
    assert!(!old_log.exists());
}
