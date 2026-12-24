use super::*;
use windows_sys::Win32::UI::WindowsAndMessaging::IDCANCEL;

const ROOT: &str = "GOLDFINCH_TRAY_TEST_ROOT";

pub(super) fn context(
    root: &std::path::Path,
) -> (
    tauri::Context<tauri::Wry>,
    tauri::utils::config::WindowConfig,
) {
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
    (context, config)
}

pub(super) fn exercise_window(
    handle: &AppHandle,
    window: &tauri::WebviewWindow,
    endpoint: &str,
    deadline: Instant,
) -> TcpStream {
    for _ in 0..2 {
        show_main(handle).expect("show main window");
        assert!(
            window.is_visible().expect("check window visibility"),
            "main window must be visible"
        );
        window.close().expect("close main window to tray");
        while window.is_visible().expect("check window visibility") {
            assert!(Instant::now() < deadline, "Window did not hide");
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(
            handle
                .state::<Bootstrap>()
                .snapshot()
                .expect("read bootstrap state")
                .endpoint
                .as_deref(),
            Some(endpoint),
            "closing to tray must preserve the backend"
        );
    }
    window_owner::request_show(
        window
            .hwnd()
            .expect("get main window handle")
            .0
            .expose_provenance()
            .cast_signed(),
    )
    .expect("request main window to show");
    while !window.is_visible().expect("check window visibility") {
        assert!(Instant::now() < deadline, "Window did not reappear");
        thread::sleep(Duration::from_millis(20));
    }
    window.close().expect("close reopened window to tray");
    while window.is_visible().expect("check window visibility") {
        assert!(Instant::now() < deadline, "Reopened window did not hide");
        thread::sleep(Duration::from_millis(20));
    }
    let address: SocketAddr = endpoint
        .trim_start_matches("http://")
        .parse()
        .expect("backend endpoint must contain a socket address");
    let mut subscriber = TcpStream::connect(address).expect("connect to backend events");
    subscriber
        .set_read_timeout(Some(POSITIVE_WAIT))
        .expect("set backend event timeout");
    write!(
        subscriber,
        "GET /api/events HTTP/1.1\r\nHost: {address}\r\n\r\n"
    )
    .expect("subscribe to backend events");
    let mut received = Vec::new();
    let mut chunk = [0; 4096];
    while !String::from_utf8_lossy(&received).contains("foundation-state") {
        let count = subscriber.read(&mut chunk).expect("read backend events");
        assert_ne!(count, 0, "The subscriber closed before its first event");
        received.extend_from_slice(&chunk[..count]);
    }
    subscriber
}

#[derive(Clone, Copy)]
pub(super) enum RetryAvailability {
    Allowed,
    Unavailable,
}

pub(super) fn wait_for(
    handle: &AppHandle,
    phase: StartupPhase,
    retry: RetryAvailability,
    deadline: Instant,
) -> app_lib::startup_state::StartupSnapshot {
    loop {
        let snapshot = handle
            .state::<Bootstrap>()
            .snapshot()
            .expect("read bootstrap state");
        if snapshot.phase == phase
            && snapshot.retry_allowed == matches!(retry, RetryAvailability::Allowed)
        {
            return snapshot;
        }
        assert!(
            Instant::now() < deadline,
            "Lifecycle did not reach {phase:?}: {:?}",
            snapshot.message
        );
        thread::sleep(Duration::from_millis(20));
    }
}

pub(super) fn wait_for_draft(window: &tauri::WebviewWindow, fragment: &str, deadline: Instant) {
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
}

pub(super) fn recover_draft_failure(
    root: &std::path::Path,
    handle: &AppHandle,
    window: &tauri::WebviewWindow,
    deadline: Instant,
) {
    if !root.join("draft-failure").exists() {
        return;
    }
    if root.join("draft-timeout").exists() {
        // The editor does not reply, so Quit asks before continuing unchecked.
        dialog::choose(
            "The Goldfinch window is not responding",
            IDCANCEL,
            Some(IDCANCEL),
            deadline,
        );
    } else {
        dialog::dismiss_error("Goldfinch did not quit. Disk unavailable", deadline);
    }
    wait_for_draft(window, "draft-released", deadline);
    assert_eq!(
        handle
            .state::<Bootstrap>()
            .snapshot()
            .expect("read bootstrap state")
            .phase,
        StartupPhase::Ready,
        "draft failure must leave the backend ready"
    );
    assert_eq!(
        fs::read_to_string(root.join("observed-draft")).expect("read saved draft"),
        "first",
        "draft failure must preserve the first saved draft"
    );
    bootstrap::request_quit(handle.clone(), handle.state())
        .expect("retry quit after draft failure");
    wait_for_draft(window, "draft-quit-waiting", deadline);
    window
        .eval("window.finishDraftSave()")
        .expect("finish saving draft");
}

pub(super) fn recover_delayed_shutdown(
    root: &std::path::Path,
    handle: &AppHandle,
    window: &tauri::WebviewWindow,
    deadline: Instant,
) {
    if !root.join("delay-shutdown").exists() {
        return;
    }
    wait_for(
        handle,
        StartupPhase::ShutdownError,
        RetryAvailability::Unavailable,
        deadline,
    );
    while !window.is_visible().expect("check window visibility") {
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
        .expect("observe shutdown failure controls");
    wait_for(
        handle,
        StartupPhase::Error,
        RetryAvailability::Unavailable,
        deadline,
    );
    fs::write(root.join("release-shutdown"), b"release").expect("release delayed shutdown");
    wait_for(
        handle,
        StartupPhase::Error,
        RetryAvailability::Allowed,
        deadline,
    );
    bootstrap::retry(handle.clone(), handle.state()).expect("retry after shutdown failure");
    wait_for(
        handle,
        StartupPhase::Ready,
        RetryAvailability::Unavailable,
        deadline,
    );
    wait_for_draft(window, "draft-first-saved", deadline);
    bootstrap::request_quit(handle.clone(), handle.state()).expect("request quit after retry");
    wait_for_draft(window, "draft-quit-waiting", deadline);
    window
        .eval("window.finishDraftSave()")
        .expect("finish saving draft");
}

pub(super) fn run_cases() {
    let parent = isolated::parent();
    let template = isolated::root_in(&parent, "goldfinch-tray-template");
    let version = common::prepare_payload(&template);
    let template_package = template.join("package");
    common::guard_payload(&template_package);
    fs::create_dir_all(template_package.join("data")).expect("create template data directory");
    fs::write(template_package.join("portable"), "").expect("mark template package portable");
    fs::write(
        template_package.join("app").join("manifest.json"),
        format!(
            r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
        ),
    )
    .expect("write template manifest");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        template_package.join("tray-test.exe"),
    )
    .expect("copy tray test executable");
    for mode in ["success", "delayed", "failure", "timeout"] {
        let root = isolated::root_in(&parent, "goldfinch-tray-test");
        common::clone_payload(&template, &root);
        let package = root.join("package");
        if matches!(mode, "failure" | "timeout") {
            fs::write(root.join("draft-failure"), b"fail once").expect("select draft failure");
        }
        if mode == "timeout" {
            fs::write(root.join("draft-timeout"), b"do not reply").expect("select draft timeout");
        }
        write_tray_frontend(&package, mode);
        if mode == "delayed" {
            fs::write(root.join("delay-shutdown"), b"delay").expect("select delayed shutdown");
            let backend = package.join("app").join("backend").join("main.js");
            let original = fs::read_to_string(&backend).expect("read test backend");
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
            .expect("write delayed shutdown backend");
            fs::remove_file(package.join("backend.exe"))
                .expect("remove shared template backend executable");
            common::compile_payload(&package);
        }
        let executable = package.join("tray-test.exe");
        let environment = isolated::environment(&root);
        let (status, output) = isolated::run_with_env(
            &root,
            &executable,
            ROOT,
            "closing_to_tray_keeps_one_backend_until_native_quit",
            CHILD_LIMIT,
            Some(&environment),
        );
        let endpoint = fs::read_to_string(root.join("endpoint")).ok();
        let owner = fs::read_to_string(root.join("owner")).ok();
        let shutdown_ui = fs::read_to_string(root.join("shutdown-ui.json")).ok();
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
        assert!(owner_released, "The backend still holds the owner mutex");
        assert!(listener_closed, "The backend listener is still reachable");
        if mode == "delayed" {
            let ui: serde_json::Value =
                serde_json::from_str(&shutdown_ui.expect("Shutdown UI was not observed"))
                    .expect("parse shutdown UI observation");
            assert_eq!(
                ui["heading"], "Goldfinch could not quit",
                "incorrect shutdown heading"
            );
            assert_eq!(ui["retryVisible"], true, "retry must be visible");
            assert_eq!(ui["cancelVisible"], true, "cancel must be visible");
        }
        cleanup::cleanup(&root, &output);
    }
    cleanup::cleanup(&template, "tray fixture template cleanup");
}

fn write_tray_frontend(package: &std::path::Path, mode: &str) {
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
                .expect("serialize draft failure mode")
            ),
        )
        .expect("write tray test frontend");
}
