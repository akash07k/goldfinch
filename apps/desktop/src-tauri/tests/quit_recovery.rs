//! Integration tests for recovery from unanswered quit requests.
#![cfg(windows)]

use std::{
    fs,
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    bootstrap::{self, Bootstrap},
    desktop_startup::create_owner_window,
    frontend,
    session_owner::try_acquire,
    startup_state::StartupPhase,
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::{Manager, utils::config::AppDirectoriesOverride};
use windows_sys::Win32::UI::WindowsAndMessaging::{IDCANCEL, IDOK};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/delayed_backend.rs"]
mod delayed_backend;
#[path = "common/dialog.rs"]
mod dialog;
#[path = "common/embedded_fixture.rs"]
mod embedded_fixture;
#[path = "common/isolated.rs"]
mod isolated;

const ROOT: &str = "GOLDFINCH_QUIT_RECOVERY_TEST_ROOT";

#[test]
fn unanswered_external_quit_offers_keep_open_or_force_quit() {
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let owner_name = format!("Local\\goldfinch-recovery-test-{}", std::process::id());
        let marker = format!("Goldfinch.RecoveryTest.{}", std::process::id());
        let _owner = try_acquire(&owner_name).unwrap().unwrap();
        let mut context = tauri::generate_context!();
        embedded_fixture::use_frontend(&mut context, &root.join("package"));
        context.config_mut().app.app_directories_override =
            Some(AppDirectoriesOverride::Root(root.join("tauri")));
        let config = &mut context.config_mut().app.windows[0];
        config.visible = false;
        config.focus = false;
        config.create = false;
        config.data_directory = Some(root.join("webview"));
        let config = config.clone();
        tauri::Builder::default()
            .any_thread()
            .manage(Bootstrap::new(owner_name.clone()))
            .plugin(frontend::plugin())
            .invoke_handler(tauri::generate_handler![
                bootstrap::bootstrap_initialize,
                bootstrap::bootstrap_snapshot,
                bootstrap::bootstrap_open_frontend,
                bootstrap::bootstrap_retry,
                bootstrap::bootstrap_quit,
                bootstrap::bootstrap_draft_quit_reply,
                bootstrap::bootstrap_cancel_quit,
                bootstrap::bootstrap_open_logs,
                bootstrap::bootstrap_open_settings,
            ])
            .setup(move |app| {
                create_owner_window(app, &config, &marker)?;
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    let deadline = Instant::now() + POSITIVE_WAIT * 2;
                    let snapshot = loop {
                        let snapshot = handle.state::<Bootstrap>().snapshot().unwrap();
                        let window = handle.get_webview_window("main").unwrap();
                        if snapshot.phase == StartupPhase::Ready
                            && window
                                .url()
                                .is_ok_and(|url| url.fragment() == Some("ready"))
                        {
                            break snapshot;
                        }
                        assert_ne!(
                            snapshot.phase,
                            StartupPhase::Error,
                            "{:?}",
                            snapshot.message
                        );
                        assert!(Instant::now() < deadline, "Frontend did not become ready");
                        thread::sleep(Duration::from_millis(20));
                    };
                    let endpoint = snapshot.endpoint.unwrap();
                    fs::write(root.join("endpoint"), &endpoint).unwrap();
                    fs::write(root.join("owner"), &owner_name).unwrap();
                    let window = handle.get_webview_window("main").unwrap();
                    dialog::request_external_quit(window.hwnd().unwrap().0.cast());
                    let force = root.join("force").exists();
                    dialog::choose(
                        "Force quitting may lose unsaved data and active work.",
                        if force { IDOK } else { IDCANCEL },
                        Some(IDCANCEL),
                        deadline,
                    );
                    if force {
                        return;
                    }
                    dialog::dismiss_error(
                        "conversation admission could not be confirmed as restored",
                        deadline,
                    );
                    assert!(window.is_visible().unwrap());
                    assert_eq!(
                        handle.state::<Bootstrap>().snapshot().unwrap().phase,
                        StartupPhase::Ready
                    );
                    let address: SocketAddr =
                        endpoint.trim_start_matches("http://").parse().unwrap();
                    assert!(TcpStream::connect_timeout(&address, POSITIVE_WAIT).is_ok());
                    fs::write(root.join("release"), b"release").unwrap();
                    while !root.join("canceled").exists() {
                        assert!(Instant::now() < deadline, "Late cancellation was not sent");
                        thread::sleep(Duration::from_millis(20));
                    }
                    fs::write(root.join("kept-open"), b"yes").unwrap();
                    handle.exit(0);
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    run_recovery_cases();
}

fn run_recovery_cases() {
    let template = isolated::root("goldfinch-quit-recovery-template");
    let version = common::prepare_payload(&template);
    for mode in [RecoveryMode::KeepOpen, RecoveryMode::ForceQuit] {
        run_recovery_case(mode, &template, &version);
    }
    cleanup::cleanup(&template, "quit recovery template cleanup");
}

#[derive(Clone, Copy)]
enum RecoveryMode {
    KeepOpen,
    ForceQuit,
}

fn run_recovery_case(mode: RecoveryMode, template: &Path, version: &str) {
    let force = matches!(mode, RecoveryMode::ForceQuit);
    let root = isolated::root("goldfinch-quit-recovery");
    common::clone_payload(template, &root);
    let package = root.join("package");
    if force {
        fs::write(root.join("force"), b"yes").expect("select force quit");
    }
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(
            package.join("app").join("manifest.json"),
            format!(
                r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
            ),
        )
        .expect("write test manifest");
    let backend = package.join("app").join("backend").join("main.js");
    delayed_backend::write(&backend, &root);
    common::guard_payload(&package);
    fs::write(
            package.join("app").join("frontend").join("index.html"),
            r#"<script>
for (const phase of ["prepare", "settle"]) window.addEventListener(`goldfinch:${phase}-quit`, (event) => {
  void window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
    requestId: typeof event.detail === "string" ? event.detail : event.detail.id,
    error: null,
    ...(phase === "prepare" ? { localDrafts: 0 } : {})
  });
});
window.location.hash = "ready";
</script>"#,
        )
        .expect("write recovery test frontend");
    let executable = package.join("recovery-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy recovery test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "unanswered_external_quit_offers_keep_open_or_force_quit",
        CHILD_LIMIT,
        Some(&environment),
    );
    let endpoint = fs::read_to_string(root.join("endpoint")).ok();
    let owner = fs::read_to_string(root.join("owner")).ok();
    let kept_open = root.join("kept-open").exists();
    let deadline = Instant::now() + POSITIVE_WAIT;
    while owner
        .as_ref()
        .is_some_and(|name| try_acquire(name).expect("check owner mutex").is_none())
        && Instant::now() < deadline
    {
        thread::sleep(Duration::from_millis(20));
    }
    let owner_released = owner
        .as_ref()
        .is_some_and(|name| try_acquire(name).expect("check owner mutex").is_some());
    let listener_closed = endpoint.as_ref().is_some_and(|endpoint| {
        let address: SocketAddr = endpoint
            .trim_start_matches("http://")
            .parse()
            .expect("backend endpoint must contain a socket address");
        TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_err()
    });
    assert!(status.is_some_and(|status| status.success()), "{output}");
    assert!(force || kept_open, "Keep-open recovery was not observed");
    assert!(owner_released, "The backend still holds the owner mutex");
    assert!(listener_closed, "The backend listener is still reachable");
    cleanup::cleanup(&root, &output);
}
