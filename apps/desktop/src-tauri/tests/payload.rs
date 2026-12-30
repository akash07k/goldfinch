//! Tests for inspecting and validating packaged backend payloads.
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use app_lib::payload::{check_runtime_version, inspect, package_info, package_info_from_resources};
use deadlines::POSITIVE_WAIT;

mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/temp.rs"]
mod temp;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = temp::root().join(format!(
            "goldfinch-payload-test-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after the Unix epoch")
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).expect("create payload fixture root");
        fs::create_dir_all(root.join("app").join("backend"))
            .expect("create payload backend directory");
        fs::create_dir_all(root.join("pi").join("theme")).expect("create payload theme directory");
        fs::create_dir_all(root.join("photon")).expect("create payload photon directory");
        for path in [
            "backend.exe",
            "pi\\llama-provider.js",
            "photon\\photon_rs_bg.wasm",
            "pi\\package.json",
            "pi\\theme\\dark.json",
            "pi\\theme\\light.json",
        ] {
            fs::write(root.join(path), b"fixture").expect("write payload fixture asset");
        }
        let fixture = Self(root);
        fixture.manifest(
            r#"{"formatVersion":1,"nativeApiVersion":1,"appVersion":"0.1.0","bunVersion":"1.4.5"}"#,
        );
        fixture
    }

    fn manifest(&self, contents: &str) {
        fs::write(self.0.join("app").join("manifest.json"), contents)
            .expect("write payload fixture manifest");
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove payload fixture");
    }
}

#[test]
fn creates_distinct_fixtures_concurrently() {
    let barrier = std::sync::Barrier::new(32);
    let fixtures = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..32)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    Fixture::new()
                })
            })
            .collect();
        threads
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .collect::<Vec<_>>()
    });
    let paths: std::collections::HashSet<_> = fixtures.iter().map(Fixture::path).collect();
    assert_eq!(paths.len(), fixtures.len());
}

#[test]
fn cloned_payloads_keep_per_case_mutations_isolated() {
    let root = temp::root().join(format!(
        "goldfinch-payload-clone-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos()
    ));
    let template = root.join("template");
    let case = root.join("case");
    for relative in [
        "package/runtime/bun.exe",
        "package/backend.exe",
        "package/app/backend/main.js",
    ] {
        let path = template.join(relative);
        fs::create_dir_all(path.parent().expect("template file parent"))
            .expect("create template payload directory");
        fs::write(path, b"template").expect("write template payload file");
    }
    common::clone_payload(&template, &case);
    fs::remove_file(case.join("package").join("backend.exe"))
        .expect("break cloned backend hard link");
    fs::write(case.join("package").join("backend.exe"), b"case").expect("replace case backend");
    fs::write(
        case.join("package")
            .join("app")
            .join("backend")
            .join("main.js"),
        b"case",
    )
    .expect("replace case backend source");
    assert_eq!(
        fs::read(template.join("package").join("backend.exe")).unwrap(),
        b"template"
    );
    assert_eq!(
        fs::read(
            template
                .join("package")
                .join("app")
                .join("backend")
                .join("main.js")
        )
        .unwrap(),
        b"template"
    );
    fs::remove_dir_all(root).expect("remove payload clone fixture");
}

#[test]
fn inspects_the_packaged_paths_and_manifest() {
    let fixture = Fixture::new();
    let payload = inspect(fixture.path(), fixture.path()).unwrap();
    assert_eq!(payload.backend, fixture.path().join("backend.exe"));
    assert_eq!(payload.pi_resources, fixture.path().join("pi"));
    assert_eq!(payload.app_version, "0.1.0");
    assert_eq!(payload.bun_version, "1.4.5");
}

#[test]
fn reads_bundled_versions_and_reports_invalid_pi_metadata() {
    let fixture = Fixture::new();
    let payload = inspect(fixture.path(), fixture.path()).unwrap();
    assert!(package_info(&payload).is_err());
    fs::write(
        fixture.path().join("pi").join("package.json"),
        r#"{"version":"1.12.0"}"#,
    )
    .unwrap();
    let info = package_info(&payload).unwrap();
    assert_eq!(info.bun_version, "1.4.5");
    assert_eq!(info.pi_version, "1.12.0");
    fs::write(
        fixture.path().join("pi").join("package.json"),
        r#"{"version":"invalid version"}"#,
    )
    .unwrap();
    assert!(package_info(&payload).is_err());
}

#[test]
fn reads_bundled_versions_without_a_backend_payload() {
    let fixture = Fixture::new();
    fs::write(
        fixture.path().join("pi").join("package.json"),
        r#"{"version":"1.12.0"}"#,
    )
    .unwrap();
    fs::remove_file(fixture.path().join("backend.exe")).unwrap();
    let info = package_info_from_resources(fixture.path()).unwrap();
    assert_eq!(info.bun_version, "1.4.5");
    assert_eq!(info.pi_version, "1.12.0");
    fixture.manifest("invalid JSON");
    assert!(package_info_from_resources(fixture.path()).is_err());
}

#[test]
fn resolves_resources_separately_from_the_sidecar() {
    let fixture = Fixture::new();
    let resources = fixture.path().join("resources");
    fs::create_dir(&resources).unwrap();
    for name in ["app", "pi"] {
        fs::rename(fixture.path().join(name), resources.join(name)).unwrap();
    }
    let payload = inspect(fixture.path(), &resources).unwrap();
    assert_eq!(payload.backend, fixture.path().join("backend.exe"));
    assert_eq!(payload.pi_resources, resources.join("pi"));
}

#[test]
fn rejects_incompatible_or_invalid_manifests() {
    let fixture = Fixture::new();
    for contents in [
        r#"{"formatVersion":2,"nativeApiVersion":1,"appVersion":"0.1.0","bunVersion":"1.4.5"}"#,
        r#"{"formatVersion":1,"nativeApiVersion":2,"appVersion":"0.1.0","bunVersion":"1.4.5"}"#,
        r#"{"formatVersion":1,"nativeApiVersion":1,"appVersion":"","bunVersion":"1.4.5"}"#,
        r#"{"formatVersion":1,"nativeApiVersion":1,"appVersion":"0.1.0","bunVersion":""}"#,
        r#"{"formatVersion":1}"#,
        "invalid JSON",
    ] {
        fixture.manifest(contents);
        let error = inspect(fixture.path(), fixture.path()).expect_err("manifest must fail");
        assert!(error.to_string().contains("manifest"), "{error}");
    }
}

#[test]
fn rejects_missing_or_non_file_required_assets() {
    let fixture = Fixture::new();
    for relative in [
        PathBuf::from("backend.exe"),
        PathBuf::from("pi").join("llama-provider.js"),
        PathBuf::from("photon").join("photon_rs_bg.wasm"),
        PathBuf::from("pi").join("package.json"),
        PathBuf::from("pi").join("theme").join("dark.json"),
        PathBuf::from("pi").join("theme").join("light.json"),
    ] {
        let path = fixture.path().join(&relative);
        fs::remove_file(&path).unwrap();
        let error = inspect(fixture.path(), fixture.path()).expect_err("missing asset must fail");
        assert!(
            error.to_string().contains(&path.display().to_string()),
            "{error}"
        );
        fs::create_dir(&path).unwrap();
        assert!(inspect(fixture.path(), fixture.path()).is_err());
        fs::remove_dir(&path).unwrap();
        fs::write(&path, "fixture").unwrap();
    }
}

#[test]
fn verifies_the_actual_bun_executable_version() {
    let result = std::process::Command::new("bun")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(result.status.success());
    let executable = PathBuf::from(String::from_utf8(result.stdout).unwrap().trim());
    let version = std::process::Command::new(&executable)
        .arg("--version")
        .output()
        .unwrap();
    assert!(version.status.success());
    let version = String::from_utf8(version.stdout).unwrap();
    check_runtime_version(&executable, version.trim(), POSITIVE_WAIT).unwrap();
    let error = check_runtime_version(&executable, "0.0.0", POSITIVE_WAIT).unwrap_err();
    assert!(error.to_string().contains("0.0.0"));
    assert!(check_runtime_version(&executable, version.trim(), std::time::Duration::ZERO).is_err());
}

#[cfg(windows)]
#[test]
fn stops_a_version_check_that_exceeds_its_execution_budget() {
    let fixture = Fixture::new();
    let executable = fixture.path().join("slow-version.cmd");
    fs::write(&executable, "@echo off\r\n:loop\r\ngoto loop\r\n").unwrap();
    let error = check_runtime_version(&executable, "1.0", std::time::Duration::from_millis(200))
        .unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
}
