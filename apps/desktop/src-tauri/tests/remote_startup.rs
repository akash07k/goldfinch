//! Integration tests for connecting to a remote backend at startup.
#![cfg(windows)]

use std::{
    fs,
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

use app_lib::{bootstrap, bootstrap::Bootstrap, frontend, session_owner::try_acquire};
use deadlines::{CHILD_LIMIT, POSITIVE_WAIT};
use proxy_fixture::serve_proxy_sign_in;
use tauri::{AppHandle, State, WebviewWindowBuilder, utils::config::AppDirectoriesOverride};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/embedded_fixture.rs"]
mod embedded_fixture;
#[path = "common/isolated.rs"]
mod isolated;
#[path = "remote_startup/local_switch.rs"]
mod local_switch;
#[path = "remote_startup/proxy_fixture.rs"]
mod proxy_fixture;

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects managed state as an owned State command argument"
)]
fn observe_local_ready(bootstrap: State<'_, Bootstrap>) {
    let root = PathBuf::from(
        std::env::var_os("GOLDFINCH_REMOTE_STARTUP_TEST")
            .expect("remote startup test root must be set"),
    );
    fs::write(
        root.join("local-ready.json"),
        serde_json::to_vec(&bootstrap.snapshot().expect("read bootstrap state"))
            .expect("serialize bootstrap state"),
    )
    .expect("write local ready observation");
}

#[tauri::command]
fn request_test_quit(app: AppHandle, bootstrap: State<'_, Bootstrap>) -> Result<(), String> {
    bootstrap::request_quit(app, bootstrap)
}

fn run_remote_fixture(root: &Path, endpoint: String) {
    let owner = format!(
        "Local\\goldfinch-remote-startup-test-{}",
        std::process::id()
    );
    let _owner = try_acquire(&owner)
        .expect("acquire test owner mutex")
        .expect("test owner mutex must be available");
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
        .manage(Bootstrap::new(owner))
        .plugin(frontend::plugin())
        .invoke_handler(tauri::generate_handler![
            bootstrap::bootstrap_initialize,
            bootstrap::bootstrap_snapshot,
            bootstrap::bootstrap_open_frontend,
            bootstrap::bootstrap_open_logs,
            bootstrap::bootstrap_quit,
            bootstrap::bootstrap_draft_quit_reply,
            observe_remote,
            observe_local_ready,
            request_test_quit,
        ])
        .setup(move |app| {
            WebviewWindowBuilder::from_config(app, &config)?
                .initialization_script(format!(
                    r#"if (location.origin === "http://tauri.localhost" && location.pathname === "/bootstrap.html" && localStorage.getItem("goldfinch.desktop.connection") === null) {{
                      localStorage.setItem("goldfinch.desktop.connection",
                        JSON.stringify({{mode: "remote", endpoint: {endpoint:?},
                          connections: [{{name: "Fixture", endpoint: {endpoint:?}}}]}}));
                    }}"#
                ))
                .build()?;
            Ok(())
        })
        .run(context)
        .expect("run remote test desktop");
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects AppHandle and State as owned command arguments"
)]
fn observe_remote(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    mode: String,
    outcome: String,
    path: String,
) {
    let root = PathBuf::from(
        std::env::var_os("GOLDFINCH_REMOTE_STARTUP_TEST")
            .or_else(|| std::env::var_os("GOLDFINCH_PROXY_WINDOW_TEST"))
            .expect("remote or proxy test root must be set"),
    );
    let snapshot = bootstrap.snapshot().expect("read bootstrap state");
    fs::write(
        root.join("observed.json"),
        serde_json::to_vec(&serde_json::json!({
            "snapshot": snapshot,
            "mode": serde_json::Value::String(mode),
            "outcome": serde_json::Value::String(outcome),
            "path": serde_json::Value::String(path),
        }))
        .expect("serialize remote observation"),
    )
    .expect("write remote observation");
    app.exit(0);
}

#[test]
fn remembered_remote_starts_without_a_local_backend() {
    run_case(
        RemoteCase::Direct,
        "remembered_remote_starts_without_a_local_backend",
    );
}

#[test]
fn proxy_sign_in_redirect_does_not_open_a_login_page() {
    run_case(
        RemoteCase::Proxy,
        "proxy_sign_in_redirect_does_not_open_a_login_page",
    );
}

#[test]
fn proxy_fixture_serves_requests_while_another_connection_is_idle() {
    const ROOT: &str = "GOLDFINCH_PROXY_IDLE_TEST";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind proxy fixture listener");
        let address = listener.local_addr().expect("get proxy fixture address");
        serve_proxy_sign_in(listener, root.clone());

        let _idle = TcpStream::connect(address).expect("connect idle proxy client");
        let deadline = Instant::now() + POSITIVE_WAIT;
        loop {
            if fs::read_to_string(root.join("proxy-requests.log"))
                .is_ok_and(|trace| trace.contains("connection 1: accepted"))
            {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "idle connection was not accepted"
            );
            thread::sleep(Duration::from_millis(10));
        }

        let mut active = TcpStream::connect(address).expect("connect active proxy client");
        active
            .set_read_timeout(Some(POSITIVE_WAIT))
            .expect("set proxy client read timeout");
        active
            .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .expect("send proxy fixture request");
        let mut response = String::new();
        active
            .read_to_string(&mut response)
            .expect("read proxy fixture response");
        assert!(response.starts_with("HTTP/1.1 200 OK\r\n"));
        let trace = fs::read_to_string(root.join("proxy-requests.log")).expect("read proxy trace");
        assert!(
            !trace.contains("connection 1: request read failed"),
            "the request waited for the idle connection:\n{trace}"
        );
        let mut incomplete = TcpStream::connect(address).expect("connect incomplete proxy client");
        incomplete
            .write_all(b"private fixture content")
            .expect("send incomplete proxy request");
        incomplete
            .shutdown(Shutdown::Write)
            .expect("close incomplete proxy request");
        let deadline = Instant::now() + POSITIVE_WAIT;
        loop {
            let trace =
                fs::read_to_string(root.join("proxy-requests.log")).expect("read proxy trace");
            if trace.contains("connection 1: request read failed after 0 bytes:")
                && trace.contains("connection 3: connection closed after 23 bytes without headers")
            {
                assert!(!trace.contains("private fixture content"));
                break;
            }
            assert!(
                Instant::now() < deadline,
                "idle and incomplete requests were not traced"
            );
            thread::sleep(Duration::from_millis(10));
        }
        return;
    }

    let root = isolated::root("goldfinch-proxy-idle");
    let executable = root.join("proxy-idle-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy proxy fixture executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "proxy_fixture_serves_requests_while_another_connection_is_idle",
        CHILD_LIMIT,
        Some(&environment),
    );
    assert!(status.is_some_and(|status| status.success()), "{output}");
    cleanup::cleanup(&root, &output);
}

#[test]
fn embedded_proxy_sign_in_shares_cookies_without_native_access() {
    run_proxy_window(ProxyWindowCase::Success);
}

#[test]
fn embedded_proxy_sign_in_reports_cookie_fetch_failure() {
    run_proxy_window(ProxyWindowCase::CookieFetchFailure);
}

#[derive(Clone, Copy)]
enum ProxyWindowCase {
    Success,
    CookieFetchFailure,
}

fn run_proxy_window(case: ProxyWindowCase) {
    const ROOT: &str = "GOLDFINCH_PROXY_WINDOW_TEST";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind proxy fixture listener");
        let address = listener.local_addr().expect("get proxy fixture address");
        let endpoint = format!("http://{address}");
        serve_proxy_sign_in(listener, root.clone());
        run_remote_fixture(&root, endpoint);
        return;
    }

    let root = isolated::root("goldfinch-proxy-window");
    let executable = root.join("proxy-window-test.exe");
    let current_executable = std::env::current_exe().expect("locate current test executable");
    fs::copy(current_executable, &executable).expect("copy proxy fixture executable");
    let frontend = root.join("package").join("app").join("frontend");
    fs::create_dir_all(&frontend).expect("create proxy fixture frontend directory");
    let html = r#"<!doctype html><script>
        (async () => {
          const params = new URLSearchParams(location.search);
          const endpoint = params.get("backend");
          let outcome = "cookie-or-native-access-failed";
          let stage = "open-sign-in";
          try {
            await window.__TAURI__.core.invoke("plugin:desktop|open_proxy_sign_in");
            for (let attempt = 0; attempt < 300; attempt++) {
              stage = "cookie-fetch";
              /* controlled failure */
              const response = await fetch(`${endpoint}/cookie`, { credentials: "include" });
              stage = "cookie-response";
              if ((await response.json()).ok) {
                outcome = "cookie-shared-ipc-denied";
                break;
              }
              await new Promise(resolve => setTimeout(resolve, 200));
            }
          } catch (error) {
            outcome = `error: ${stage} (${error instanceof TypeError ? "TypeError" : "other"})`;
          }
          await window.__TAURI__.core.invoke("observe_remote", {
            mode: params.get("mode"), outcome, path: location.pathname
          });
        })();
        </script>"#;
    let html = match case {
        ProxyWindowCase::CookieFetchFailure => html.replace(
            "/* controlled failure */",
            "throw new TypeError('private fixture value');",
        ),
        ProxyWindowCase::Success => html.to_owned(),
    };
    fs::write(frontend.join("index.html"), html).expect("write proxy fixture frontend");
    let environment = isolated::environment(&root);
    let test_name = match case {
        ProxyWindowCase::CookieFetchFailure => {
            "embedded_proxy_sign_in_reports_cookie_fetch_failure"
        }
        ProxyWindowCase::Success => "embedded_proxy_sign_in_shares_cookies_without_native_access",
    };
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        test_name,
        CHILD_LIMIT,
        Some(&environment),
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    let trace = fs::read_to_string(root.join("proxy-requests.log"))
        .unwrap_or_else(|error| format!("<unavailable: {error}>"));
    let diagnostics = format!("{output}\nproxy fixture trace:\n{trace}");
    assert!(
        status.is_some_and(|status| status.success()),
        "{diagnostics}"
    );
    cleanup::cleanup(&root, &diagnostics);
    let result: serde_json::Value = serde_json::from_str(
        &observed.unwrap_or_else(|| panic!("Sign-in outcome was not observed\n{diagnostics}")),
    )
    .expect("parse proxy fixture observation");
    if matches!(case, ProxyWindowCase::CookieFetchFailure) {
        assert_eq!(
            result["outcome"], "error: cookie-fetch (TypeError)",
            "{result}\n{diagnostics}"
        );
        assert!(
            !diagnostics.contains("private fixture value"),
            "proxy fixture diagnostics exposed the error message"
        );
    } else {
        assert_eq!(
            result["outcome"], "cookie-shared-ipc-denied",
            "{result}\n{diagnostics}"
        );
        assert!(
            trace.contains("cookie present: true; native denied: true"),
            "proxy fixture trace did not record the successful sign-in"
        );
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RemoteCase {
    Direct,
    Proxy,
}

fn serve_remote_case(listener: TcpListener, mode: RemoteCase) {
    thread::spawn(move || {
        // WebView may preconnect, so an idle connection must not delay requests.
        for stream in listener.incoming().flatten() {
            thread::spawn(move || serve_remote_connection(stream, mode));
        }
    });
}

fn serve_remote_connection(mut stream: TcpStream, mode: RemoteCase) {
    stream
        .set_read_timeout(Some(POSITIVE_WAIT))
        .expect("set remote fixture read timeout");
    let mut request = Vec::new();
    let mut chunk = [0; 1024];
    while !request.windows(4).any(|window| window == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(size) => request.extend_from_slice(&chunk[..size]),
        }
    }
    let request = String::from_utf8_lossy(&request);
    if mode == RemoteCase::Proxy && request.starts_with("POST /api/controller ") {
        stream
            .write_all(
                b"HTTP/1.1 302 Found\r\nLocation: /login\r\nAccess-Control-Allow-Origin: http://tauri.localhost\r\nAccess-Control-Allow-Credentials: true\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .expect("send proxy redirect");
        return;
    }
    let body = if request.starts_with("POST /api/controller ") {
        r#"{"id":"fixture"}"#
    } else if request.starts_with("GET /api/events?controller=fixture ") {
        "event: foundation-state\ndata: {}\n\n"
    } else if mode == RemoteCase::Proxy && request.starts_with("GET /login ") {
        "<h1>Proxy sign-in</h1>"
    } else {
        panic!("Unexpected fixture request: {request}");
    };
    let response = format!(
        "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: http://tauri.localhost\r\nAccess-Control-Allow-Credentials: true\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        if body.starts_with("<h1>") {
            "text/html"
        } else if body.starts_with("event:") {
            "text/event-stream"
        } else {
            "application/json"
        },
        body.len()
    );
    stream
        .write_all(response.as_bytes())
        .expect("send remote fixture response");
}

fn run_case(mode: RemoteCase, test_name: &str) {
    const ROOT: &str = "GOLDFINCH_REMOTE_STARTUP_TEST";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind remote fixture listener");
        let endpoint = format!(
            "http://{}",
            listener.local_addr().expect("get remote fixture address")
        );
        serve_remote_case(listener, mode);
        run_remote_fixture(&root, endpoint);
        return;
    }

    let root = isolated::root("goldfinch-remote-startup");
    let executable = root.join("remote-startup-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy remote startup test executable");
    let frontend = root.join("package").join("app").join("frontend");
    fs::create_dir_all(&frontend).expect("create remote fixture frontend directory");
    fs::write(
        frontend.join("index.html"),
        r#"<!doctype html><script>
        const params = new URLSearchParams(location.search);
        const endpoint = params.get("backend");
        fetch(`${endpoint}/api/controller`, { method: "POST", credentials: "include" })
          .then(response => {
            if (response.headers.get("content-type")?.includes("text/html")) {
              window.__TAURI__.core.invoke("observe_remote", {
                mode: params.get("mode"), outcome: "login-hidden", path: location.pathname
              });
              return null;
            }
            return response.json();
          })
          .then(result => {
            if (!result) return;
            const { id } = result;
            const events = new EventSource(`${endpoint}/api/events?controller=${id}`, { withCredentials: true });
            events.addEventListener("foundation-state", () => {
              events.close();
              window.__TAURI__.core.invoke("observe_remote", {
                mode: params.get("mode"), outcome: "connected", path: location.pathname
              });
            });
          });
        </script>"#,
    )
    .expect("write remote fixture frontend");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        test_name,
        CHILD_LIMIT,
        Some(&environment),
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    assert!(status.is_some_and(|status| status.success()), "{output}");
    cleanup::cleanup(&root, &output);
    let snapshot: serde_json::Value =
        serde_json::from_str(&observed.expect("Remote startup was not observed"))
            .expect("parse remote startup observation");
    assert_eq!(
        snapshot["snapshot"]["phase"], "ready",
        "remote startup did not reach ready"
    );
    assert!(
        snapshot["snapshot"]["endpoint"]
            .as_str()
            .expect("observed endpoint must be a string")
            .starts_with("http://127.0.0.1:"),
        "remote startup must use the fixture endpoint"
    );
    assert_eq!(snapshot["mode"], "remote", "incorrect connection mode");
    assert_eq!(
        snapshot["outcome"],
        if mode == RemoteCase::Proxy {
            "login-hidden"
        } else {
            "connected"
        },
        "unexpected remote connection outcome"
    );
    assert_eq!(snapshot["path"], "/index.html", "incorrect frontend path");
}
