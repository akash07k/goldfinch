//! Integration tests for desktop runtime startup and retry.
#![cfg(windows)]

use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    desktop_runtime::{DesktopRuntime, StartupPaths},
    session_owner::try_acquire,
    startup_state::{StartupPhase, StartupSnapshot},
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::utils::config::AppDirectoriesOverride;

mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/isolated.rs"]
mod isolated;

fn wait_for(runtime: &DesktopRuntime, phase: StartupPhase) -> StartupSnapshot {
    let deadline = Instant::now() + POSITIVE_WAIT;
    loop {
        let snapshot = runtime.snapshot().expect("read desktop startup snapshot");
        if snapshot.phase == phase && (phase != StartupPhase::Error || snapshot.retry_allowed) {
            return snapshot;
        }
        assert!(Instant::now() < deadline, "Startup did not reach {phase:?}");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn retries_payload_failure_with_same_root_and_real_backend() {
    const ROOT: &str = "GOLDFINCH_RUNTIME_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let owner_name = format!("Local\\goldfinch-runtime-test-{}", std::process::id());
        let owner = try_acquire(&owner_name).unwrap().unwrap();
        let runtime = Arc::new(DesktopRuntime::new(owner_name, Arc::new(Mutex::new(None))));
        let mut context = tauri::generate_context!();
        context.config_mut().app.app_directories_override =
            Some(AppDirectoriesOverride::Root(root.join("tauri")));
        context.config_mut().app.windows[0].create = false;
        tauri::Builder::default()
            .any_thread()
            .setup(move |app| {
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    let _owner = owner;
                    let paths = StartupPaths {
                        package_root: root.join("package"),
                        resource_root: root.join("package"),
                        data_root: root.join("data"),
                    };
                    runtime.start(handle.clone(), move || Ok(paths)).unwrap();
                    let failed = wait_for(&runtime, StartupPhase::Error);
                    assert!(failed.message.unwrap().contains("manifest"));
                    assert!(!root.join("data").join("settings.toml").exists());
                    let version = fs::read_to_string(root.join("version.txt")).unwrap();
                    let manifest = format!(
                        r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
                    );
                    fs::write(root.join("package").join("app").join("manifest.json"), manifest).unwrap();
                    runtime
                        .start(handle.clone(), || Err(std::io::Error::other("paths were resolved twice")))
                        .unwrap();
                    let ready = wait_for(&runtime, StartupPhase::Ready);
                    assert!(ready.endpoint.unwrap().starts_with("http://127.0.0.1:"));
                    assert!(root.join("data").join("settings.toml").is_file());
                    let runs = fs::read_dir(root.join("data").join("logs")).unwrap().count();
                    assert_eq!(runs, 1);
                    fs::write(root.join("finished"), b"yes").unwrap();
                    runtime.request_shutdown().unwrap();
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    let root = isolated::root("goldfinch-runtime-test");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    let backend = package.join("app").join("backend").join("main.js");
    let script = fs::read_to_string(&backend).unwrap();
    fs::write(&backend, common::block_backend_network(&script)).unwrap();
    common::compile_payload(&package);
    fs::write(root.join("version.txt"), version).unwrap();
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &std::env::current_exe().unwrap(),
        ROOT,
        "retries_payload_failure_with_same_root_and_real_backend",
        CHILD_LIMIT,
        Some(&environment),
    );
    let finished = root.join("finished").is_file();
    assert!(
        status.is_some_and(|status| status.success()) && finished,
        "isolated startup failed (status {status:?}):\n{output}"
    );
    fs::remove_dir_all(root).unwrap();
}
