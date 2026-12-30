//! Tests for native log-run creation and retention.
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use app_lib::{
    log_runs::create_log_run,
    payload::{PackageInfo, Payload},
};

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
    assert!(run.id.contains("--pid-"));
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(run.directory.join("run.json")).unwrap()).unwrap();
    assert_eq!(manifest["formatVersion"], 1);
    assert_eq!(manifest["runId"], run.id);
    assert_eq!(
        manifest["dataRoot"],
        fixture.path().to_string_lossy().as_ref()
    );
    assert!(manifest["startedAtUtc"].as_str().unwrap().ends_with('Z'));
    assert_eq!(manifest["runtime"]["webview"]["status"], "unavailable");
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
fn records_webview_startup_without_losing_run_identity() {
    let fixture = Fixture::new();
    let run = create_log_run(fixture.path()).unwrap();
    run.set_webview_startup(Ok("130.0.0.0".into())).unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(run.directory.join("run.json")).unwrap()).unwrap();
    assert_eq!(manifest["runId"], run.id);
    assert_eq!(manifest["runtime"]["webview"]["status"], "available");
    assert_eq!(manifest["runtime"]["webview"]["version"], "130.0.0.0");
    run.set_webview_startup(Err("runtime missing".into()))
        .unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(run.directory.join("run.json")).unwrap()).unwrap();
    assert_eq!(manifest["runtime"]["webview"]["status"], "unavailable");
    assert!(
        manifest["runtime"]["webview"]["reason"]
            .as_str()
            .unwrap()
            .contains("runtime missing")
    );
    let payload = Payload {
        backend: fixture.path().join("backend.exe"),
        pi_resources: fixture.path().join("pi"),
        app_version: "1.2.3".into(),
        bun_version: "1.5.0".into(),
    };
    let package = PackageInfo {
        bun_version: "1.5.0".into(),
        pi_version: "2.0.0".into(),
    };
    run.set_package_identity(&payload, Some(&package)).unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(run.directory.join("run.json")).unwrap()).unwrap();
    assert_eq!(manifest["package"]["appVersion"], "1.2.3");
    assert_eq!(manifest["package"]["piVersion"], "2.0.0");
    run.set_package_identity(&payload, None).unwrap();
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(run.directory.join("run.json")).unwrap()).unwrap();
    assert!(manifest["package"]["piVersion"].is_null());
}

#[test]
fn prunes_legacy_and_readable_runs_by_recorded_time() {
    let fixture = Fixture::new();
    let logs = fixture.path().join("logs");
    fs::create_dir(&logs).unwrap();
    for milliseconds in [2, 4, 6, 8, 10, 12] {
        let run = logs.join(format!("run-{:020}-{:010}", milliseconds * 1_000_000, 1));
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
    }
    for milliseconds in [1, 3, 5, 7, 9, 11] {
        let name = format!("1970-01-01_00-00-00.{milliseconds:03}--pid-1--run-{milliseconds:06x}");
        let run = logs.join(&name);
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
        fs::write(
            run.join("run.json"),
            serde_json::to_vec(&serde_json::json!({
                "formatVersion": 1,
                "runId": name,
                "pid": 1,
                "startedAtLocal": format!("1970-01-01_00-00-00.{milliseconds:03}"),
                "startedAtUtc": format!("1970-01-01T00:00:00.{milliseconds:03}Z"),
                "startedAtEpochMs": milliseconds,
                "dataRoot": "fixture",
                "runtime": {
                    "os": "windows",
                    "arch": "x86_64",
                    "build": "debug",
                    "webview": {"status": "unavailable", "reason": "fixture"}
                },
                "package": null
            }))
            .unwrap(),
        )
        .unwrap();
    }
    let current = create_log_run(fixture.path()).unwrap();
    assert_eq!(fs::read_dir(&logs).unwrap().count(), 10);
    assert!(current.directory.is_dir());
    assert!(
        !logs
            .join(format!("run-{:020}-{:010}", 2_000_000, 1))
            .exists()
    );
    assert!(
        !logs
            .join("1970-01-01_00-00-00.001--pid-1--run-000001")
            .exists()
    );
    assert!(
        !logs
            .join("1970-01-01_00-00-00.003--pid-1--run-000003")
            .exists()
    );
}

#[test]
fn preserves_unverifiable_legacy_and_inconsistent_recent_runs() {
    let fixture = Fixture::new();
    let recent = create_log_run(fixture.path()).unwrap();
    let manifest_path = recent.directory.join("run.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
    manifest["startedAtEpochMs"] = 0.into();
    fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();

    let logs = fixture.path().join("logs");
    let legacy = logs.join(format!("run-{:020}-{:010}", 1, 1));
    fs::create_dir(&legacy).unwrap();
    fs::write(legacy.join(".goldfinch-run"), "").unwrap();
    fs::write(legacy.join("run.json"), "{").unwrap();
    for nanos in 2..=13_u128 {
        let run = logs.join(format!("run-{nanos:020}-{:010}", 1));
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
    }

    let current = create_log_run(fixture.path()).unwrap();
    assert!(current.prune_warning.is_some());
    assert!(recent.directory.is_dir());
    assert!(legacy.is_dir());
    assert!(!logs.join(format!("run-{:020}-{:010}", 2, 1)).exists());
}

#[test]
fn validates_manifest_identity_and_accepts_matching_legacy_metadata() {
    let fixture = Fixture::new();
    let recent = create_log_run(fixture.path()).unwrap();
    let manifest_path = recent.directory.join("run.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
    let epoch_ms = manifest["startedAtEpochMs"].as_u64().unwrap();
    let logs = fixture.path().join("logs");
    let legacy_name = format!("run-{:020}-{:010}", u128::from(epoch_ms) * 1_000_000, 1);
    let legacy = logs.join(&legacy_name);
    fs::create_dir(&legacy).unwrap();
    fs::write(legacy.join(".goldfinch-run"), "").unwrap();
    manifest["runId"] = legacy_name.into();
    manifest["pid"] = 1.into();
    fs::write(
        legacy.join("run.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();

    manifest["runId"] = recent.id.into();
    manifest["pid"] = 0.into();
    manifest["startedAtEpochMs"] = 0.into();
    manifest["startedAtUtc"] = "1970-01-01T00:00:00.000Z".into();
    fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    for nanos in 1..=12_u128 {
        let run = logs.join(format!("run-{nanos:020}-{:010}", 1));
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
    }

    let current = create_log_run(fixture.path()).unwrap();
    assert!(current.prune_warning.is_some());
    assert!(recent.directory.is_dir());
    assert!(legacy.is_dir());
    assert!(!logs.join(format!("run-{:020}-{:010}", 4, 1)).exists());
    assert!(logs.join(format!("run-{:020}-{:010}", 5, 1)).exists());
}

#[test]
fn malformed_readable_manifest_warns_but_prunes_verified_old_runs() {
    let fixture = Fixture::new();
    let logs = fixture.path().join("logs");
    let bad = logs.join("2025-01-01_00-00-00.000--pid-1--run-000001");
    fs::create_dir_all(&bad).unwrap();
    fs::write(bad.join(".goldfinch-run"), "").unwrap();
    fs::write(bad.join("run.json"), "{").unwrap();
    let missing = logs.join("2025-01-01_00-00-00.000--pid-1--run-000002");
    fs::create_dir(&missing).unwrap();
    fs::write(missing.join(".goldfinch-run"), "").unwrap();
    let unowned = logs.join("2025-01-01_00-00-00.000--pid-1--run-000003");
    fs::create_dir(&unowned).unwrap();
    for nanos in 1..=12_u128 {
        let run = logs.join(format!("run-{nanos:020}-{:010}", 1));
        fs::create_dir(&run).unwrap();
        fs::write(run.join(".goldfinch-run"), "").unwrap();
    }
    let current = create_log_run(fixture.path()).unwrap();
    assert!(current.prune_warning.is_some());
    assert!(bad.is_dir());
    assert!(missing.is_dir());
    assert!(unowned.is_dir());
    assert_eq!(fs::read_dir(&logs).unwrap().count(), 13);
    for nanos in 1..=12_u128 {
        let run = logs.join(format!("run-{nanos:020}-{:010}", 1));
        assert_eq!(run.exists(), nanos >= 4, "run {nanos}");
    }
    let next = create_log_run(fixture.path()).unwrap();
    assert!(next.prune_warning.is_some());
    assert!(bad.is_dir());
    assert!(missing.is_dir());
    assert!(unowned.is_dir());
    assert_eq!(fs::read_dir(&logs).unwrap().count(), 13);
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
fn starts_with_a_warning_when_an_old_run_cannot_be_removed() {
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

    let run = result.expect("a locked old run should not stop logging");
    let warning = run
        .prune_warning
        .expect("old run removal should be reported");
    assert!(warning.contains("Cannot remove old log run"));
    assert!(run.directory.is_dir());
    assert!(old_log.parent().unwrap().join(".goldfinch-run").is_file());
    assert_eq!(fs::read_to_string(&old_log).unwrap(), "keep");
    assert_eq!(create_log_run(fixture.path()).unwrap().prune_warning, None);
    assert!(!old_log.exists());
}
