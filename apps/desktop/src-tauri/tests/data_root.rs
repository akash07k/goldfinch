//! Tests for portable and installed data-root selection.
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use app_lib::data_root::resolve_data_root;

#[path = "common/temp.rs"]
mod temp;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = format!(
            "goldfinch-data-root-test-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock must be after the Unix epoch")
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = temp::root().join(unique);
        fs::create_dir(&path).expect("create data-root fixture");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).expect("remove data-root fixture");
    }
}

#[test]
fn portable_marker_selects_adjacent_data_without_resolving_installed_data() {
    let fixture = Fixture::new();
    assert_eq!(
        fixture.path().parent(),
        Some(
            if cfg!(windows) {
                PathBuf::from(r"C:\temp\goldfinch")
            } else {
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .ancestors()
                    .nth(4)
                    .unwrap()
                    .join("temp")
                    .join("goldfinch")
            }
            .as_path()
        )
    );
    fs::write(fixture.path().join("portable"), "").unwrap();

    let root = resolve_data_root(fixture.path(), || panic!("installed root was queried")).unwrap();
    assert_eq!(root, fixture.path().join("data"));
}

#[test]
fn velopack_portable_data_is_outside_the_replaceable_current_directory() {
    let fixture = Fixture::new();
    let current = fixture.path().join("current");
    fs::create_dir(&current).unwrap();
    fs::write(fixture.path().join(".portable"), "").unwrap();
    fs::write(current.join("portable"), "").unwrap();
    fs::write(current.join("sq.version"), "").unwrap();

    let root = resolve_data_root(&current, || panic!("installed root was queried")).unwrap();
    assert_eq!(root, fixture.path().join("data"));

    fs::remove_file(current.join("portable")).unwrap();
    let root = resolve_data_root(&current, || panic!("installed root was queried")).unwrap();
    assert_eq!(root, fixture.path().join("data"));
}

#[test]
fn incomplete_velopack_portable_layout_does_not_select_replaceable_data() {
    let fixture = Fixture::new();
    let current = fixture.path().join("current");
    fs::create_dir(&current).unwrap();
    fs::write(current.join("portable"), "").unwrap();
    fs::write(current.join("sq.version"), "").unwrap();

    let error = resolve_data_root(&current, || panic!("installed root was queried")).unwrap_err();
    assert!(error.to_string().contains(".portable"));

    fs::remove_file(current.join("sq.version")).unwrap();
    fs::write(fixture.path().join("Update.exe"), "").unwrap();
    let error = resolve_data_root(&current, || panic!("installed root was queried")).unwrap_err();
    assert!(error.to_string().contains(".portable"));

    fs::create_dir(fixture.path().join(".portable")).unwrap();
    assert_eq!(
        resolve_data_root(&current, || panic!("installed root was queried"))
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidData
    );
}

#[test]
fn standalone_portable_named_current_keeps_adjacent_data() {
    let fixture = Fixture::new();
    let current = fixture.path().join("current");
    fs::create_dir(&current).unwrap();
    fs::write(current.join("portable"), "").unwrap();

    let root = resolve_data_root(&current, || panic!("installed root was queried")).unwrap();
    assert_eq!(root, current.join("data"));
}

#[test]
fn installed_mode_uses_the_supplied_local_app_data_root() {
    let fixture = Fixture::new();
    let installed = fixture.path().join("local").join("dev.goldfinch.desktop");

    let root = resolve_data_root(fixture.path(), || Ok(installed.clone())).unwrap();
    assert_eq!(root, installed);
}

#[test]
fn reports_invalid_marker_and_installed_resolution_errors() {
    let fixture = Fixture::new();
    fs::create_dir(fixture.path().join("portable")).unwrap();
    assert_eq!(
        resolve_data_root(fixture.path(), || Ok(PathBuf::new()))
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidData
    );
    fs::remove_dir(fixture.path().join("portable")).unwrap();
    let error = resolve_data_root(fixture.path(), || {
        Err(io::Error::other("local app data unavailable"))
    })
    .unwrap_err();
    assert!(error.to_string().contains("local app data unavailable"));
}

#[test]
fn rejects_relative_roots_instead_of_using_the_working_directory() {
    let fixture = Fixture::new();
    assert_eq!(
        resolve_data_root(Path::new("relative"), || Ok(fixture.0.clone()))
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidInput
    );
    assert_eq!(
        resolve_data_root(fixture.path(), || Ok(PathBuf::from("relative")))
            .unwrap_err()
            .kind(),
        ErrorKind::InvalidInput
    );
}

#[test]
fn tauri_identifier_matches_the_installed_data_root_contract() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(config["identifier"], "dev.goldfinch.desktop");
}
