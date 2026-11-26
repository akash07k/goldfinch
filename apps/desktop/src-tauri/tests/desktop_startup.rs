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
use tauri::{
    AppHandle, Manager, WebviewWindowBuilder, utils::config::AppDirectoriesOverride,
    webview::PageLoadEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, RegisterWindowMessageW};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/dialog.rs"]
mod dialog;
#[path = "common/embedded_fixture.rs"]
mod embedded_fixture;
#[path = "common/isolated.rs"]
mod isolated;

#[tauri::command]
fn observe_bootstrap(
    app: AppHandle,
    heading: String,
    details: String,
    retry_enabled: bool,
    logs_enabled: bool,
) {
    let root = std::env::var_os("GOLDFINCH_BOOTSTRAP_TEST_ROOT").unwrap();
    let result = serde_json::json!({
        "heading": heading,
        "details": details,
        "retryEnabled": retry_enabled,
        "logsEnabled": logs_enabled,
    });
    fs::write(
        std::path::PathBuf::from(root).join("observed.json"),
        result.to_string(),
    )
    .unwrap();
    app.exit(0);
}

#[tauri::command]
fn observe_shutdown(heading: String, retry_visible: bool, cancel_visible: bool) {
    let root = PathBuf::from(std::env::var_os("GOLDFINCH_TRAY_TEST_ROOT").unwrap());
    fs::write(
        root.join("shutdown-ui.json"),
        serde_json::json!({
            "heading": heading,
            "retryVisible": retry_visible,
            "cancelVisible": cancel_visible,
        })
        .to_string(),
    )
    .unwrap();
}

#[tauri::command]
fn observe_draft(draft: String) {
    let root = PathBuf::from(std::env::var_os("GOLDFINCH_TRAY_TEST_ROOT").unwrap());
    fs::write(root.join("observed-draft"), draft).unwrap();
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
                    let deadline = Instant::now() + Duration::from_secs(10);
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
        Duration::from_secs(30),
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    let observed: serde_json::Value =
        serde_json::from_str(&observed.expect("startup was not observed")).unwrap();
    assert_eq!(observed["heading"], "Goldfinch needs attention");
    assert!(observed["details"].as_str().unwrap().contains("manifest"));
    assert_eq!(observed["retryEnabled"], true);
    assert_eq!(observed["logsEnabled"], true);
}

fn finish_owner_test() {
    const ROOT: &str = "GOLDFINCH_TAURI_OWNER_TEST_ROOT";
    let root = isolated::root("goldfinch-tauri-test");
    let (status, output) = isolated::run(
        &root,
        &std::env::current_exe().unwrap(),
        ROOT,
        "tauri_creates_and_marks_a_hidden_owner_window",
        Duration::from_secs(30),
    );
    let created = root.join("created").is_file();
    cleanup::cleanup(&root, &output);
    assert!(
        status.is_some_and(|status| status.success()) && created,
        "hidden Tauri owner failed (status {status:?}):\n{output}"
    );
}

