//! Integration tests for handling a missing embedded frontend.
#![cfg(windows)]

use std::{
    fs,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    bootstrap::{self, Bootstrap},
    desktop_startup::allow_navigation,
    frontend,
    session_owner::try_acquire,
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::{Manager, WebviewWindowBuilder, utils::config::AppDirectoriesOverride};
use windows_sys::Win32::UI::WindowsAndMessaging::{IDCANCEL, IDOK};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/dialog.rs"]
mod dialog;
#[path = "common/isolated.rs"]
mod isolated;

const ROOT: &str = "GOLDFINCH_MISSING_FRONTEND_TEST_ROOT";

#[test]
fn missing_embedded_frontend_reports_error_and_can_quit() {
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let owner = format!("Local\\goldfinch-missing-frontend-{}", std::process::id());
        let _owner = try_acquire(&owner).unwrap().unwrap();
        let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert!(
            !context
                .assets()
                .iter()
                .any(|(path, _)| path == "/index.html")
        );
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
            .manage(Bootstrap::new(owner))
            .plugin(frontend::plugin())
            .invoke_handler(tauri::generate_handler![
                bootstrap::bootstrap_initialize,
                bootstrap::bootstrap_snapshot,
                bootstrap::bootstrap_open_frontend,
                bootstrap::bootstrap_quit,
                bootstrap::bootstrap_draft_quit_reply,
            ])
            .setup(move |app| {
                let handle = app.handle().clone();
                let navigation_handle = handle.clone();
                let window = WebviewWindowBuilder::from_config(app, &config)?
                    .on_navigation(move |url| allow_navigation(&navigation_handle, url))
                    .build()?;
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    let deadline = Instant::now() + POSITIVE_WAIT;
                    loop {
                        window
                            .eval(
                                r#"if (document.getElementById("heading")?.textContent === "Goldfinch could not start"
                                    && document.getElementById("details")?.textContent.includes("The embedded frontend is missing")
                                    && !document.getElementById("quit")?.disabled)
                                        location.hash = "missing-frontend-reported";"#,
                            )
                            .unwrap();
                        if window
                            .url()
                            .is_ok_and(|url| url.fragment() == Some("missing-frontend-reported"))
                        {
                            fs::write(root.join("finished"), b"yes").unwrap();
                            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
                            dialog::choose(
                                "The Goldfinch window is not responding",
                                IDOK,
                                Some(IDCANCEL),
                                deadline,
                            );
                            return;
                        }
                        assert!(Instant::now() < deadline, "Missing frontend was not reported");
                        thread::sleep(Duration::from_millis(20));
                    }
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    verify_missing_frontend();
}

fn verify_missing_frontend() {
    let root = isolated::root("goldfinch-missing-frontend-test");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    let backend = package.join("app").join("backend").join("main.js");
    let script = fs::read_to_string(&backend).expect("read test backend");
    fs::write(&backend, common::block_backend_network(&script))
        .expect("write network-blocked backend");
    common::compile_payload(&package);
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(
        package.join("app").join("manifest.json"),
        format!(
            r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
        ),
    )
    .expect("write test manifest");
    let executable = package.join("missing-frontend-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy missing frontend test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "missing_embedded_frontend_reports_error_and_can_quit",
        CHILD_LIMIT,
        Some(&environment),
    );
    let finished = root.join("finished").is_file();
    assert!(
        status.is_some_and(|status| status.success()) && finished,
        "{output}"
    );
    cleanup::cleanup(&root, &output);
}
