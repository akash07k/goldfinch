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
use tauri::{
    AppHandle, Manager, WebviewWindowBuilder, utils::config::AppDirectoriesOverride,
    webview::PageLoadEvent,
};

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
        &std::env::current_exe().expect("locate current test executable"),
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
        let mut context = tauri::generate_context!();
        embedded_fixture::use_frontend(&mut context, &root.join("package"));
        context.set_default_window_icon(Some(tauri::image::Image::new_owned(
            vec![255; 32 * 32 * 4],
            32,
            32,
        )));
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
                observe_shutdown,
                observe_draft,
            ])
            .on_window_event(close_to_tray)
            .setup(move |app| {
                create_owner_window(app, &config, &marker)?;
                create_tray(app)?;
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let deadline = Instant::now() + Duration::from_secs(35);
                    let wait_for = |phase, retry_allowed| {
                        loop {
                            let snapshot = handle.state::<Bootstrap>().snapshot().unwrap();
                            if snapshot.phase == phase && snapshot.retry_allowed == retry_allowed {
                                return snapshot;
                            }
                            assert!(
                                Instant::now() < deadline,
                                "Lifecycle did not reach {phase:?}: {:?}",
                                snapshot.message
                            );
                            thread::sleep(Duration::from_millis(20));
                        }
                    };
                    let snapshot = wait_for(StartupPhase::Ready, false);
                    let endpoint = snapshot.endpoint.unwrap();
                    let window = handle.get_webview_window("main").unwrap();
                    let wait_for_draft = |fragment: &str| {
                        while !window
                            .url()
                            .is_ok_and(|url| url.fragment() == Some(fragment))
                        {
                            assert!(
                                Instant::now() < deadline,
                                "Draft fixture did not reach {fragment}"
                            );
                            thread::sleep(Duration::from_millis(20));
                        }
                    };
                    wait_for_draft("draft-first-saved");
                    for _ in 0..2 {
                        show_main(&handle).unwrap();
                        assert!(window.is_visible().unwrap());
                        window.close().unwrap();
                        while window.is_visible().unwrap() {
                            assert!(Instant::now() < deadline, "Window did not hide");
                            thread::sleep(Duration::from_millis(20));
                        }
                        assert_eq!(
                            handle.state::<Bootstrap>().snapshot().unwrap().endpoint,
                            Some(endpoint.clone())
                        );
                    }
                    window_owner::request_show(
                        window.hwnd().unwrap().0.expose_provenance().cast_signed(),
                    )
                    .unwrap();
                    while !window.is_visible().unwrap() {
                        assert!(Instant::now() < deadline, "Window did not reappear");
                        thread::sleep(Duration::from_millis(20));
                    }
                    window.close().unwrap();
                    while window.is_visible().unwrap() {
                        assert!(Instant::now() < deadline, "Reopened window did not hide");
                        thread::sleep(Duration::from_millis(20));
                    }
                    let address: SocketAddr =
                        endpoint.trim_start_matches("http://").parse().unwrap();
                    let mut subscriber = TcpStream::connect(address).unwrap();
                    subscriber
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    write!(
                        subscriber,
                        "GET /api/events HTTP/1.1\r\nHost: {address}\r\n\r\n"
                    )
                    .unwrap();
                    let mut received = Vec::new();
                    let mut chunk = [0; 4096];
                    while !String::from_utf8_lossy(&received).contains("foundation-state") {
                        let count = subscriber.read(&mut chunk).unwrap();
                        assert_ne!(count, 0, "The subscriber closed before its first event");
                        received.extend_from_slice(&chunk[..count]);
                    }
                    fs::write(root.join("endpoint"), endpoint).unwrap();
                    fs::write(root.join("owner"), owner_name).unwrap();
                    let sender = Command::new(std::env::current_exe().unwrap())
                        .args([
                            "--exact",
                            "closing_to_tray_keeps_one_backend_until_native_quit",
                        ])
                        .env(QUIT_MARKER, marker)
                        .output()
                        .unwrap();
                    assert!(
                        sender.status.success(),
                        "Quit sender failed: {}",
                        String::from_utf8_lossy(&sender.stderr)
                    );
                    wait_for_draft("draft-quit-waiting");
                    assert_eq!(
                        handle.state::<Bootstrap>().snapshot().unwrap().phase,
                        StartupPhase::Ready
                    );
                    let saved_draft = || fs::read_to_string(root.join("observed-draft")).unwrap();
                    assert_eq!(saved_draft(), "first");
                    window.eval("window.finishDraftSave()").unwrap();
                    if root.join("draft-failure").exists() {
                        let error = if root.join("draft-timeout").exists() {
                            "The editor did not confirm its draft was saved"
                        } else {
                            "The draft was not saved: Disk unavailable"
                        };
                        dialog::dismiss_error(error, deadline);
                        wait_for_draft("draft-released");
                        assert_eq!(
                            handle.state::<Bootstrap>().snapshot().unwrap().phase,
                            StartupPhase::Ready
                        );
                        assert_eq!(saved_draft(), "first");
                        bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
                        wait_for_draft("draft-quit-waiting");
                        window.eval("window.finishDraftSave()").unwrap();
                    }
                    let request_deadline = Instant::now() + Duration::from_secs(5);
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
                    if root.join("delay-shutdown").exists() {
                        wait_for(StartupPhase::ShutdownError, false);
                        while !window.is_visible().unwrap() {
                            assert!(Instant::now() < deadline, "Shutdown failure was hidden");
                            thread::sleep(Duration::from_millis(20));
                        }
                        window
                            .eval(
                                r#"const observeShutdown = setInterval(() => {
                                    const heading = document.getElementById("heading");
                                    const retry = document.getElementById("retry-quit");
                                    const cancel = document.getElementById("cancel-quit");
                                    if (heading.textContent !== "Goldfinch could not quit") return;
                                    clearInterval(observeShutdown);
                                    window.__TAURI__.core.invoke("observe_shutdown", {
                                        heading: heading.textContent,
                                        retryVisible: !retry.hidden,
                                        cancelVisible: !cancel.hidden,
                                    });
                                    cancel.click();
                                }, 25);"#,
                            )
                            .unwrap();
                        wait_for(StartupPhase::Error, false);
                        fs::write(root.join("release-shutdown"), b"release").unwrap();
                        wait_for(StartupPhase::Error, true);
                        bootstrap::retry(handle.clone(), handle.state()).unwrap();
                        wait_for(StartupPhase::Ready, false);
                        wait_for_draft("draft-first-saved");
                        bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
                        wait_for_draft("draft-quit-waiting");
                        window.eval("window.finishDraftSave()").unwrap();
                    }
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    for mode in ["success", "delayed", "failure", "timeout"] {
        let root = isolated::root("goldfinch-tray-test");
        let version = common::prepare_payload(&root);
        let package = root.join("package");
        if matches!(mode, "failure" | "timeout") {
            fs::write(root.join("draft-failure"), b"fail once").unwrap();
        }
        if mode == "timeout" {
            fs::write(root.join("draft-timeout"), b"do not reply").unwrap();
        }
        fs::create_dir_all(package.join("data")).unwrap();
        fs::write(
            package.join("app").join("frontend").join("index.html"),
            format!(
                r#"<script>
const save = async (draft) => {{
  localStorage.setItem("test-draft", draft);
  await window.__TAURI__.core.invoke("observe_draft", {{ draft: localStorage.getItem("test-draft") }});
}};
let failure = {};
const first = save("first").then(() => {{
  window.location.hash = "draft-first-saved";
}});
window.addEventListener("goldfinch:prepare-quit", async (event) => {{
  window.location.hash = "draft-quit-waiting";
  await first;
  await new Promise((resolve) => {{ window.finishDraftSave = resolve; }});
  if (failure) {{
    const outcome = failure;
    failure = "";
    if (outcome === "failure") {{
      await window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {{
        requestId: event.detail, error: "Disk unavailable"
      }});
    }}
    return;
  }}
  await save("latest");
  await window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {{
    requestId: event.detail, error: null, localDrafts: 0
  }});
}});
window.addEventListener("goldfinch:release-quit", () => {{
  window.location.hash = "draft-released";
}});
window.addEventListener("goldfinch:settle-quit", (event) => {{
  void window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {{
    requestId: event.detail.id, error: null
  }});
}});
</script>"#,
                serde_json::to_string(if matches!(mode, "failure" | "timeout") {
                    mode
                } else {
                    ""
                })
                .unwrap()
            ),
        )
        .unwrap();
        if mode == "delayed" {
            fs::write(root.join("delay-shutdown"), b"delay").unwrap();
            let backend = package.join("app").join("backend").join("main.js");
            let original = fs::read_to_string(&backend).unwrap();
            fs::write(
                &backend,
                format!(
                    r#"import {{ existsSync as testExists }} from "node:fs";
const testServe = Bun.serve;
Bun.serve = (...args) => {{
  const server = testServe(...args);
  const stop = server.stop.bind(server);
  server.stop = async (...args) => {{
    while (!testExists(`${{process.env.GOLDFINCH_TRAY_TEST_ROOT}}/release-shutdown`)) await Bun.sleep(20);
    return stop(...args);
  }};
  return server;
}};
{original}"#
                ),
            )
            .unwrap();
        }
        common::guard_payload(&package);
        fs::write(package.join("portable"), "").unwrap();
        fs::write(
            package.join("app").join("manifest.json"),
            format!(
                r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
            ),
        )
        .unwrap();
        let executable = package.join("tray-test.exe");
        fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
        let environment = isolated::environment(&root);
        let (status, output) = isolated::run_with_env(
            &root,
            &executable,
            ROOT,
            "closing_to_tray_keeps_one_backend_until_native_quit",
            Duration::from_secs(60),
            Some(&environment),
        );
        let endpoint = fs::read_to_string(root.join("endpoint")).ok();
        let owner = fs::read_to_string(root.join("owner")).ok();
        let shutdown_ui = fs::read_to_string(root.join("shutdown-ui.json")).ok();
        let owner_released = owner
            .as_ref()
            .is_some_and(|name| try_acquire(name).unwrap().is_some());
        let listener_closed = endpoint.as_ref().is_some_and(|endpoint| {
            let address: SocketAddr = endpoint.trim_start_matches("http://").parse().unwrap();
            TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_err()
        });
        cleanup::cleanup(&root, &output);
        assert!(status.is_some_and(|status| status.success()), "{output}");
        assert!(owner_released, "The backend still holds the owner mutex");
        assert!(listener_closed, "The backend listener is still reachable");
        if mode == "delayed" {
            let ui: serde_json::Value =
                serde_json::from_str(&shutdown_ui.expect("Shutdown UI was not observed")).unwrap();
            assert_eq!(ui["heading"], "Goldfinch could not quit");
            assert_eq!(ui["retryVisible"], true);
            assert_eq!(ui["cancelVisible"], true);
        }
    }
}
