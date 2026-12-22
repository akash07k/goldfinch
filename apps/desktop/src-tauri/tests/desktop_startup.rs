//! Integration tests for desktop startup and bootstrap UI.
#![cfg(windows)]

use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    bootstrap::{self, Bootstrap},
    desktop_startup::{close_to_tray, create_owner_window, create_tray, show_main},
    frontend,
    session_owner::try_acquire,
    startup_state::StartupPhase,
    window_owner,
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::{
    AppHandle, Manager, WebviewWindowBuilder, utils::config::AppDirectoriesOverride,
    webview::PageLoadEvent,
};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/dialog.rs"]
mod dialog;
#[path = "common/embedded_fixture.rs"]
mod embedded_fixture;
#[path = "common/isolated.rs"]
mod isolated;
#[path = "common/tray_scenario.rs"]
mod tray_scenario;

#[tauri::command]
#[expect(
    clippy::fn_params_excessive_bools,
    clippy::needless_pass_by_value,
    reason = "The Tauri command receives owned handles and individual frontend fields"
)]
fn observe_bootstrap(
    app: AppHandle,
    heading: String,
    details: String,
    retry_enabled: bool,
    logs_enabled: bool,
) {
    let root =
        std::env::var_os("GOLDFINCH_BOOTSTRAP_TEST_ROOT").expect("bootstrap test root must be set");
    let result = serde_json::json!({
        "heading": serde_json::Value::String(heading),
        "details": serde_json::Value::String(details),
        "retryEnabled": retry_enabled,
        "logsEnabled": logs_enabled,
    });
    fs::write(
        std::path::PathBuf::from(root).join("observed.json"),
        result.to_string(),
    )
    .expect("write bootstrap observation");
    app.exit(0);
}

#[tauri::command]
#[expect(
    clippy::fn_params_excessive_bools,
    reason = "The Tauri command receives individual frontend fields"
)]
fn observe_shutdown(heading: String, retry_visible: bool, cancel_visible: bool) {
    let root = PathBuf::from(
        std::env::var_os("GOLDFINCH_TRAY_TEST_ROOT").expect("tray test root must be set"),
    );
    fs::write(
        root.join("shutdown-ui.json"),
        serde_json::json!({
            "heading": serde_json::Value::String(heading),
            "retryVisible": retry_visible,
            "cancelVisible": cancel_visible,
        })
        .to_string(),
    )
    .expect("write shutdown observation");
}

#[tauri::command]
fn observe_draft(draft: String) {
    let root = PathBuf::from(
        std::env::var_os("GOLDFINCH_TRAY_TEST_ROOT").expect("tray test root must be set"),
    );
    fs::write(root.join("observed-draft"), draft).expect("write draft observation");
}

#[test]
fn embeds_the_bootstrap_without_a_development_server() {
    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    assert!(context.config().build.dev_url.is_none());
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert!(config["build"].get("beforeBuildCommand").is_none());
    let page = context
        .assets()
        .get(&"bootstrap.html".into())
        .expect("bootstrap page must be embedded");
    assert!(std::str::from_utf8(&page).unwrap().contains("Goldfinch"));
}

#[test]
fn tauri_creates_and_marks_a_hidden_owner_window() {
    const ROOT: &str = "GOLDFINCH_TAURI_OWNER_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = std::path::PathBuf::from(root);
        let marker = format!("Goldfinch.HiddenOwnerTest.{}", std::process::id());
        let mut context = tauri::generate_context!();
        context.config_mut().app.app_directories_override =
            Some(AppDirectoriesOverride::Root(root.clone()));
        let config = &mut context.config_mut().app.windows[0];
        config.visible = false;
        config.focus = false;
        config.create = false;
        config.data_directory = Some(root.join("webview"));
        let window = config.clone();
        tauri::Builder::default()
            .any_thread()
            .setup(move |app| {
                create_owner_window(app, &window, &marker)?;
                assert!(window_owner::find(&marker)?.is_some());
                let window = app.get_webview_window("main").unwrap();
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    let deadline = Instant::now() + POSITIVE_WAIT;
                    while Instant::now() < deadline {
                        let _ = window.eval("document.title = 'Test — Goldfinch'");
                        if window
                            .title()
                            .is_ok_and(|title| title == "Test — Goldfinch")
                        {
                            fs::write(root.join("created"), b"yes").unwrap();
                            handle.exit(0);
                            return;
                        }
                        thread::sleep(Duration::from_millis(25));
                    }
                    eprintln!("The native window title did not follow the document title");
                    handle.exit(1);
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    finish_owner_test();
}

#[test]
fn embedded_bootstrap_reports_missing_payload_with_actions() {
    const ROOT: &str = "GOLDFINCH_BOOTSTRAP_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = std::path::PathBuf::from(root);
        let mut context = tauri::generate_context!();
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
                .manage(Bootstrap::new(format!(
                    "Local\\goldfinch-bootstrap-test-{}",
                    std::process::id()
                )))
                .plugin(frontend::plugin())
                .invoke_handler(tauri::generate_handler![
                    bootstrap::bootstrap_initialize,
                    bootstrap::bootstrap_snapshot,
                    bootstrap::bootstrap_open_frontend,
                    bootstrap::bootstrap_retry,
                    bootstrap::bootstrap_quit,
                    bootstrap::bootstrap_open_logs,
                    bootstrap::bootstrap_open_settings,
                    observe_bootstrap,
                ])
                .setup(move |app| {
                    WebviewWindowBuilder::from_config(app, &config)?
                        .on_page_load(|window, payload| {
                            if payload.event() == PageLoadEvent::Finished {
                                window.eval(
                                    r#"const observer = setInterval(() => {
                                        const heading = document.getElementById("heading");
                                        const retry = document.getElementById("retry");
                                        const logs = document.getElementById("logs");
                                        if (heading?.textContent === "Goldfinch needs attention" && !retry.disabled) {
                                            clearInterval(observer);
                                            window.__TAURI__.core.invoke("observe_bootstrap", {
                                                heading: heading.textContent,
                                                details: document.getElementById("details").textContent,
                                                retryEnabled: !retry.disabled,
                                                logsEnabled: !logs.disabled,
                                            });
                                        }
                                    }, 25);"#,
                                ).unwrap();
                            }
                        })
                        .build()?;
                    Ok(())
                })
                .run(context)
                .unwrap();
        return;
    }

    let root = isolated::root("goldfinch-bootstrap-test");
    let executable = root.join("bootstrap-test.exe");
    fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
    let (status, output) = isolated::run(
        &root,
        &executable,
        ROOT,
        "embedded_bootstrap_reports_missing_payload_with_actions",
        CHILD_LIMIT,
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    assert!(status.is_some_and(|status| status.success()), "{output}");
    let observed: serde_json::Value =
        serde_json::from_str(&observed.expect("startup was not observed")).unwrap();
    assert_eq!(observed["heading"], "Goldfinch needs attention");
    assert!(observed["details"].as_str().unwrap().contains("manifest"));
    assert_eq!(observed["retryEnabled"], true);
    assert_eq!(observed["logsEnabled"], true);
    cleanup::cleanup(&root, &output);
}

fn finish_owner_test() {
    const ROOT: &str = "GOLDFINCH_TAURI_OWNER_TEST_ROOT";
    let root = isolated::root("goldfinch-tauri-test");
    let (status, output) = isolated::run(
        &root,
        &std::env::current_exe().expect("locate current test executable"),
        ROOT,
        "tauri_creates_and_marks_a_hidden_owner_window",
        CHILD_LIMIT,
    );
    let created = root.join("created").is_file();
    assert!(
        status.is_some_and(|status| status.success()) && created,
        "hidden Tauri owner failed (status {status:?}):\n{output}"
    );
    cleanup::cleanup(&root, &output);
}

#[test]
fn closing_to_tray_keeps_one_backend_until_native_quit() {
    const ROOT: &str = "GOLDFINCH_TRAY_TEST_ROOT";
    const QUIT_MARKER: &str = "GOLDFINCH_TRAY_QUIT_MARKER";
    if let Some(marker) = std::env::var_os(QUIT_MARKER) {
        let marker = marker.into_string().unwrap();
        let window = window_owner::find(&marker).unwrap().unwrap();
        dialog::request_external_quit(std::ptr::with_exposed_provenance_mut(
            window.cast_unsigned(),
        ));
        return;
    }
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let owner_name = format!("Local\\goldfinch-tray-test-{}", std::process::id());
        let marker = format!("Goldfinch.TrayTest.{}", std::process::id());
        let _owner = try_acquire(&owner_name).unwrap().unwrap();
        let (context, config) = tray_scenario::context(&root);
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
                observe_shutdown,
                observe_draft,
            ])
            .on_window_event(close_to_tray)
            .setup(move |app| {
                create_owner_window(app, &config, &marker)?;
                create_tray(app)?;
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    let deadline = Instant::now() + POSITIVE_WAIT * 2;
                    let snapshot = tray_scenario::wait_for(
                        &handle,
                        StartupPhase::Ready,
                        tray_scenario::RetryAvailability::Unavailable,
                        deadline,
                    );
                    let endpoint = snapshot.endpoint.unwrap();
                    let window = handle.get_webview_window("main").unwrap();
                    let wait_for_draft =
                        |fragment: &str| tray_scenario::wait_for_draft(&window, fragment, deadline);
                    wait_for_draft("draft-first-saved");
                    let _subscriber =
                        tray_scenario::exercise_window(&handle, &window, &endpoint, deadline);
                    fs::write(root.join("endpoint"), endpoint).unwrap();
                    fs::write(root.join("owner"), owner_name).unwrap();
                    send_external_quit(QUIT_MARKER, &marker);
                    wait_for_draft("draft-quit-waiting");
                    assert_eq!(
                        handle.state::<Bootstrap>().snapshot().unwrap().phase,
                        StartupPhase::Ready
                    );
                    let saved_draft = || fs::read_to_string(root.join("observed-draft")).unwrap();
                    assert_eq!(saved_draft(), "first");
                    window.eval("window.finishDraftSave()").unwrap();
                    tray_scenario::recover_draft_failure(&root, &handle, &window, deadline);
                    let request_deadline = Instant::now() + POSITIVE_WAIT;
                    while handle.state::<Bootstrap>().snapshot().unwrap().phase
                        == StartupPhase::Ready
                    {
                        if Instant::now() >= request_deadline {
                            eprintln!("External Quit request was not handled");
                            handle.exit(1);
                            return;
                        }
                        thread::sleep(Duration::from_millis(20));
                    }
                    assert_eq!(saved_draft(), "latest");
                    tray_scenario::recover_delayed_shutdown(&root, &handle, &window, deadline);
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    tray_scenario::run_cases();
}

fn send_external_quit(marker_variable: &str, marker: &str) {
    let executable = std::env::current_exe().expect("locate current test executable");
    let sender = Command::new(executable)
        .args([
            "--exact",
            "closing_to_tray_keeps_one_backend_until_native_quit",
        ])
        .env(marker_variable, marker)
        .output()
        .expect("run the quit sender");
    assert!(
        sender.status.success()
            && String::from_utf8_lossy(&sender.stdout).contains("running 1 test"),
        "Quit sender failed: {}{}",
        String::from_utf8_lossy(&sender.stdout),
        String::from_utf8_lossy(&sender.stderr)
    );
}
