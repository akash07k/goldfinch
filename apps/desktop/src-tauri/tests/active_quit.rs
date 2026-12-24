//! Integration tests for quit behavior with active sessions.
#![cfg(windows)]

use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    bootstrap::{self, Bootstrap},
    desktop_startup::{close_to_tray, create_owner_window, create_tray},
    frontend,
    session_owner::try_acquire,
    startup_state::StartupPhase,
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::{AppHandle, Manager, utils::config::AppDirectoriesOverride};
use windows_sys::Win32::UI::WindowsAndMessaging::{IDCANCEL, IDOK, PostMessageW, WM_COMMAND};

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
#[path = "common/preflight.rs"]
mod preflight;
#[path = "active_quit/remote_switch.rs"]
mod remote_switch;
#[path = "common/settlement.rs"]
mod settlement;

fn post(endpoint: &str, path: &str, body: &str) -> String {
    let address: SocketAddr = endpoint
        .trim_start_matches("http://")
        .parse()
        .expect("backend endpoint must contain a socket address");
    let mut stream = TcpStream::connect(address).expect("connect to backend");
    stream
        .set_read_timeout(Some(POSITIVE_WAIT))
        .expect("set backend response timeout");
    write!(
        stream,
        "POST {path} HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .expect("send backend request");
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .expect("read backend response");
    response
}

fn get(endpoint: &str, path: &str) -> String {
    let address: SocketAddr = endpoint
        .trim_start_matches("http://")
        .parse()
        .expect("backend endpoint must contain a socket address");
    let mut stream = TcpStream::connect(address).expect("connect to backend");
    stream
        .set_read_timeout(Some(POSITIVE_WAIT))
        .expect("set backend response timeout");
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
    )
    .expect("send backend request");
    let mut response = String::new();
    stream
        .read_to_string(&mut response)
        .expect("read backend response");
    response
}

fn wait_for_event(endpoint: &str, matches: impl Fn(&serde_json::Value) -> bool) {
    let address: SocketAddr = endpoint
        .trim_start_matches("http://")
        .parse()
        .expect("backend endpoint must contain a socket address");
    let mut stream = TcpStream::connect(address).expect("connect to backend events");
    stream
        .set_read_timeout(Some(POSITIVE_WAIT))
        .expect("set backend event timeout");
    write!(
        stream,
        "GET /api/events HTTP/1.1\r\nHost: {address}\r\n\r\n"
    )
    .expect("subscribe to backend events");
    let mut data = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let count = stream.read(&mut chunk).expect("read backend events");
        assert_ne!(count, 0, "The event stream ended before the expected input");
        data.extend_from_slice(&chunk[..count]);
        let found = String::from_utf8_lossy(&data)
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .any(|event| matches(&event));
        if found {
            return;
        }
    }
}

fn wait_for_input(endpoint: &str, session_id: &str) {
    wait_for_event(endpoint, |event| {
        let sessions = event["session"].as_object().into_iter().chain(
            event["background"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|session| session.as_object()),
        );
        sessions.into_iter().any(|session| {
            session.get("sessionId").and_then(|id| id.as_str()) == Some(session_id)
                && session
                    .get("inputs")
                    .and_then(|inputs| inputs.as_array())
                    .is_some_and(|inputs| {
                        inputs
                            .iter()
                            .any(|input| input["method"] == "project-trust")
                    })
        })
    });
}

fn wait_for_pending_input(endpoint: &str) {
    wait_for_event(endpoint, |event| {
        event["session"]
            .get("inputs")
            .and_then(|inputs| inputs.as_array())
            .is_some_and(|inputs| !inputs.is_empty())
    });
}

fn wait_for_dialog() -> isize {
    dialog::wait_for_text(
        "Conversations have work or pending messages",
        Instant::now() + POSITIVE_WAIT,
    )
}

fn answer_dialog(dialog: isize, choice: i32) {
    let window = std::ptr::with_exposed_provenance_mut(dialog.cast_unsigned());
    let choice = usize::try_from(choice).expect("dialog button IDs are non-negative");
    // SAFETY: The dialog handle is opaque and WM_COMMAND carries only a numeric button ID.
    let posted = unsafe { PostMessageW(window, WM_COMMAND, choice, 0) };
    assert_ne!(posted, 0, "could not post a response to the dialog");
}

fn run_test_desktop(
    root: &Path,
    label: &str,
    marker: &str,
    exercise: impl FnOnce(AppHandle) + Send + 'static,
) {
    // SAFETY: Environment mutation is safe on Windows, even with multiple threads.
    unsafe { std::env::set_var("HOME", root.join("home")) };
    // SAFETY: Environment mutation is safe on Windows, even with multiple threads.
    unsafe { std::env::set_var("USERPROFILE", root.join("home")) };
    // SAFETY: Environment mutation is safe on Windows, even with multiple threads.
    unsafe { std::env::set_var("PI_CODING_AGENT_DIR", root.join("home").join("agent")) };
    // SAFETY: Environment mutation is safe on Windows, even with multiple threads.
    unsafe { std::env::set_var("PI_OFFLINE", "1") };
    let owner_name = format!("Local\\goldfinch-{label}-test-{}", std::process::id());
    let marker = format!("Goldfinch.{marker}Test.{}", std::process::id());
    let _owner = try_acquire(&owner_name)
        .expect("acquire test owner mutex")
        .expect("test owner mutex must be available");
    fs::write(root.join("owner"), &owner_name).expect("write test owner name");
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
        .manage(Bootstrap::new(owner_name))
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
        .on_window_event(close_to_tray)
        .setup(move |app| {
            create_owner_window(app, &config, &marker)?;
            create_tray(app)?;
            let handle = app.handle().clone();
            thread::spawn(move || {
                // A panic here must end the app instead of waiting out the limit.
                let _exit_on_panic = ExitOnPanic;
                exercise(handle);
            });
            Ok(())
        })
        .run(context)
        .expect("run test desktop");
}

fn ready_endpoint(handle: &AppHandle, deadline: Instant) -> String {
    loop {
        let state = handle
            .state::<Bootstrap>()
            .snapshot()
            .expect("read bootstrap state");
        let window = handle
            .get_webview_window("main")
            .expect("main test window must exist");
        if state.phase == StartupPhase::Ready
            && window
                .url()
                .is_ok_and(|url| url.fragment() == Some("ready"))
        {
            return state.endpoint.expect("ready backend must have an endpoint");
        }
        assert_ne!(state.phase, StartupPhase::Error, "{:?}", state.message);
        assert!(
            Instant::now() < deadline,
            "Backend was not ready: {:?}",
            window.url()
        );
        thread::sleep(Duration::from_millis(20));
    }
}

const DRAFT_QUIT_ROOT: &str = "GOLDFINCH_DRAFT_QUIT_TEST_ROOT";

#[test]
fn draft_loss_warning_is_cancelable_from_external_and_visible_quit() {
    if let Some(root) = std::env::var_os(DRAFT_QUIT_ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        run_test_desktop(&root, "draft-quit", "DraftQuit", move |handle| {
            let root = worker_root;
            let deadline = Instant::now() + POSITIVE_WAIT;
            let endpoint = ready_endpoint(&handle, deadline);
            fs::write(root.join("endpoint"), &endpoint).unwrap();
            let window = handle.get_webview_window("main").unwrap();
            let check_preserved = || {
                window
                    .eval(
                        r#"location.hash =
                  localStorage.getItem("test-draft-first") === "first draft" &&
                  localStorage.getItem("test-draft-second") === "second draft"
                    ? "drafts-preserved" : "drafts-lost";"#,
                    )
                    .unwrap();
                while !window
                    .url()
                    .is_ok_and(|url| url.fragment() == Some("drafts-preserved"))
                {
                    assert!(Instant::now() < deadline, "Local drafts were not preserved");
                    thread::sleep(Duration::from_millis(20));
                }
            };
            dialog::request_external_quit(window.hwnd().unwrap().0.cast());
            dialog::choose(
                "manual recovery after restart: 2",
                IDCANCEL,
                Some(IDCANCEL),
                deadline,
            );
            while !window
                .url()
                .is_ok_and(|url| url.fragment() == Some("released-1"))
            {
                assert!(Instant::now() < deadline, "Editor was not released");
                thread::sleep(Duration::from_millis(20));
            }
            check_preserved();
            window.eval("window.testDraftError = true").unwrap();
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            dialog::dismiss_error("Local draft storage unavailable", deadline);
            while !window
                .url()
                .is_ok_and(|url| url.fragment() == Some("released-2"))
            {
                assert!(
                    Instant::now() < deadline,
                    "Editor was not released after error"
                );
                thread::sleep(Duration::from_millis(20));
            }
            window.eval("window.testDraftError = false").unwrap();
            check_preserved();
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            dialog::choose(
                "manual recovery after restart: 2",
                IDCANCEL,
                Some(IDCANCEL),
                deadline,
            );
            while !window
                .url()
                .is_ok_and(|url| url.fragment() == Some("released-3"))
            {
                assert!(Instant::now() < deadline, "Editor was not released");
                thread::sleep(Duration::from_millis(20));
            }
            check_preserved();
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            dialog::choose(
                "manual recovery after restart: 2",
                IDOK,
                Some(IDCANCEL),
                deadline,
            );
            fs::write(root.join("confirmed"), b"yes").unwrap();
        });
        return;
    }
    run_draft_quit_test();
}

fn run_draft_quit_test() {
    let root = isolated::root("goldfinch-draft-quit-test");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    common::guard_payload(&package);
    fs::write(
        package.join("app").join("frontend").join("index.html"),
        r#"<script>
localStorage.setItem("test-draft-first", "first draft");
localStorage.setItem("test-draft-second", "second draft");
for (const phase of ["prepare", "settle"]) window.addEventListener(`goldfinch:${phase}-quit`, (event) => {
  void window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
    requestId: typeof event.detail === "string" ? event.detail : event.detail.id,
    error: phase === "prepare" && window.testDraftError ? "Local draft storage unavailable" : null,
    ...(phase === "prepare" && !window.testDraftError ? { localDrafts: 2 } : {})
  });
});
let releases = 0;
window.addEventListener("goldfinch:release-quit", () => {
  window.location.hash = "released-" + ++releases;
});
window.location.hash = "ready";
</script>"#,
    )
    .expect("write draft quit frontend");
    fs::create_dir_all(root.join("project")).expect("create test project");
    fs::create_dir_all(root.join("home").join("agent")).expect("create test agent");
    fs::create_dir_all(package.join("data")).expect("create test data directory");
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(
        package.join("app").join("manifest.json"),
        format!(r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#),
    ).expect("write test manifest");
    let executable = package.join("draft-quit-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy draft quit test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        DRAFT_QUIT_ROOT,
        "draft_loss_warning_is_cancelable_from_external_and_visible_quit",
        CHILD_LIMIT,
        Some(&environment),
    );
    let confirmed = root.join("confirmed").is_file();
    let owner = fs::read_to_string(root.join("owner")).ok();
    let endpoint = fs::read_to_string(root.join("endpoint")).ok();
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
    assert!(confirmed, "Quit was not confirmed: {output}");
    assert!(owner_released, "The backend still holds the owner mutex");
    assert!(listener_closed, "The backend listener is still reachable");
    cleanup::cleanup(&root, &output);
}

const ACTIVE_QUIT_ROOT: &str = "GOLDFINCH_ACTIVE_QUIT_TEST_ROOT";

#[test]
fn external_cancel_then_bootstrap_confirm_preserve_pending_input() {
    if let Some(root) = std::env::var_os(ACTIVE_QUIT_ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        run_test_desktop(&root, "active-quit", "ActiveQuit", move |handle| {
            let root = worker_root;
            let deadline = Instant::now() + POSITIVE_WAIT;
            let endpoint = ready_endpoint(&handle, deadline);
            fs::write(root.join("endpoint"), &endpoint).unwrap();
            let body = serde_json::json!({ "cwd": root.join("project") }).to_string();
            let open = || post(&endpoint, "/api/conversation/open", &body);
            let response = open();
            assert!(response.contains("202 Accepted"), "{response}");
            let body = response.split_once("\r\n\r\n").unwrap().1;
            let session_id = serde_json::from_str::<serde_json::Value>(body).unwrap()["sessionId"]
                .as_str()
                .unwrap()
                .to_owned();
            wait_for_input(&endpoint, &session_id);
            let window = handle.get_webview_window("main").unwrap();
            assert!(!window.is_visible().unwrap());
            dialog::request_external_quit(window.hwnd().unwrap().0.cast());
            let dialog = wait_for_dialog();
            println!("External Quit confirmation appeared");
            let response = open();
            assert!(
                response.contains("conversation-admission-closed"),
                "{response}"
            );
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            answer_dialog(dialog, IDCANCEL);
            let deadline = Instant::now() + POSITIVE_WAIT;
            loop {
                let response = open();
                if response.contains("202 Accepted") {
                    break;
                }

                assert!(
                    response.contains("conversation-admission-closed"),
                    "{response}"
                );
                assert!(
                    Instant::now() < deadline,
                    "Quit cancellation did not restore admission"
                );
                thread::sleep(Duration::from_millis(20));
            }
            wait_for_input(&endpoint, &session_id);
            assert!(window.is_visible().unwrap());
            fs::write(root.join("canceled"), b"yes").unwrap();
            println!("Quit cancellation preserved the pending input");
            window.hide().unwrap();
            thread::sleep(Duration::from_millis(100));
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            answer_dialog(wait_for_dialog(), IDOK);
        });
        return;
    }

    run_active_quit_test();
}

fn run_active_quit_test() {
    let root = isolated::root("goldfinch-active-quit-test");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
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
    .expect("write active quit frontend");
    fs::create_dir_all(root.join("project").join(".pi").join("extensions"))
        .expect("create test extensions directory");
    fs::create_dir_all(root.join("home").join("agent")).expect("create test agent");
    fs::write(
        root.join("project")
            .join(".pi")
            .join("extensions")
            .join("fixture.js"),
        "export default () => {};",
    )
    .expect("write test extension");
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(
        package.join("app").join("manifest.json"),
        format!(r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#),
    ).expect("write test manifest");
    let executable = package.join("active-quit-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy active quit test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ACTIVE_QUIT_ROOT,
        "external_cancel_then_bootstrap_confirm_preserve_pending_input",
        CHILD_LIMIT,
        Some(&environment),
    );
    let canceled = root.join("canceled").is_file();
    let owner = fs::read_to_string(root.join("owner")).ok();
    let endpoint = fs::read_to_string(root.join("endpoint")).ok();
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
    assert!(
        status.is_some_and(|status| status.success()),
        "canceled={canceled}\n{output}"
    );
    assert!(canceled, "Cancel was not observed: {output}");
    assert!(owner_released, "The backend still holds the owner mutex");
    assert!(listener_closed, "The backend listener is still reachable");
    cleanup::cleanup(&root, &output);
}
