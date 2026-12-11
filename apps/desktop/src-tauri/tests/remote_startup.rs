//! Integration tests for connecting to a remote backend at startup.
#![cfg(windows)]

use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};

use app_lib::{bootstrap, bootstrap::Bootstrap, frontend, session_owner::try_acquire};
use tauri::{AppHandle, State, WebviewWindowBuilder, utils::config::AppDirectoriesOverride};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/embedded_fixture.rs"]
mod embedded_fixture;
#[path = "common/isolated.rs"]
mod isolated;
#[path = "remote_startup/local_switch.rs"]
mod local_switch;

#[tauri::command]
fn observe_local_ready(bootstrap: State<'_, Bootstrap>) {
    let root = PathBuf::from(std::env::var_os("GOLDFINCH_REMOTE_STARTUP_TEST").unwrap());
    fs::write(
        root.join("local-ready.json"),
        serde_json::to_vec(&bootstrap.snapshot().unwrap()).unwrap(),
    )
    .unwrap();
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
    let _owner = try_acquire(&owner).unwrap().unwrap();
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
        .unwrap();
}

#[tauri::command]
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
            .unwrap(),
    );
    let snapshot = bootstrap.snapshot().unwrap();
    fs::write(
        root.join("observed.json"),
        serde_json::to_vec(
            &serde_json::json!({ "snapshot": snapshot, "mode": mode, "outcome": outcome, "path": path }),
        )
        .unwrap(),
    )
    .unwrap();
    app.exit(0);
}

#[test]
fn remembered_remote_starts_without_a_local_backend() {
    run_case(false, "remembered_remote_starts_without_a_local_backend");
}

#[test]
fn proxy_sign_in_redirect_does_not_open_a_login_page() {
    run_case(true, "proxy_sign_in_redirect_does_not_open_a_login_page");
}

#[test]
fn embedded_proxy_sign_in_shares_cookies_without_native_access() {
    const ROOT: &str = "GOLDFINCH_PROXY_WINDOW_TEST";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || {
            let mut denied = false;
            for mut stream in listener.incoming().flatten() {
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = Vec::new();
                let mut chunk = [0; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let size = stream.read(&mut chunk).unwrap();
                    if size == 0 {
                        break;
                    }
                    request.extend_from_slice(&chunk[..size]);
                }
                let request = String::from_utf8_lossy(&request);
                let (content_type, body) = if request.starts_with("GET / ") {
                    (
                        "text/html",
                        r#"<script>
                        (async () => {
                          document.cookie = "proxy=granted; Path=/; SameSite=None; Secure";
                          let denied = true;
                          try {
                            if (window.__TAURI__?.core) {
                              await window.__TAURI__.core.invoke("bootstrap_snapshot");
                              denied = false;
                            }
                          } catch {}
                          await fetch(`/mark?denied=${denied}`);
                        })();
                        </script>"#
                            .to_owned(),
                    )
                } else if request.starts_with("GET /mark?") {
                    denied = request.starts_with("GET /mark?denied=true ");
                    ("text/plain", "ok".to_owned())
                } else if request.starts_with("GET /cookie ") {
                    let cookie = request.to_ascii_lowercase().contains("proxy=granted");
                    (
                        "application/json",
                        format!(r#"{{"ok":{}}}"#, cookie && denied),
                    )
                } else {
                    ("text/plain", "unexpected".to_owned())
                };
                let response = format!(
                    "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: http://tauri.localhost\r\nAccess-Control-Allow-Credentials: true\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        run_remote_fixture(&root, endpoint);
        return;
    }

    let root = isolated::root("goldfinch-proxy-window");
    let executable = root.join("proxy-window-test.exe");
    fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
    let frontend = root.join("package").join("app").join("frontend");
    fs::create_dir_all(&frontend).unwrap();
    fs::write(
        frontend.join("index.html"),
        r#"<!doctype html><script>
        (async () => {
          const params = new URLSearchParams(location.search);
          const endpoint = params.get("backend");
          let outcome = "cookie-or-native-access-failed";
          try {
            await window.__TAURI__.core.invoke("plugin:desktop|open_proxy_sign_in");
            for (let attempt = 0; attempt < 50; attempt++) {
              const response = await fetch(`${endpoint}/cookie`, { credentials: "include" });
              if ((await response.json()).ok) {
                outcome = "cookie-shared-ipc-denied";
                break;
              }
              await new Promise(resolve => setTimeout(resolve, 200));
            }
          } catch (error) {
            outcome = `error: ${String(error)}`;
          }
          await window.__TAURI__.core.invoke("observe_remote", {
            mode: params.get("mode"), outcome, path: location.pathname
          });
        })();
        </script>"#,
    )
    .unwrap();
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "embedded_proxy_sign_in_shares_cookies_without_native_access",
        Duration::from_secs(30),
        Some(&environment),
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    let result: serde_json::Value =
        serde_json::from_str(&observed.expect("Sign-in outcome was not observed")).unwrap();
    assert_eq!(result["outcome"], "cookie-shared-ipc-denied", "{result}");
}

fn run_case(proxy: bool, test_name: &str) {
    const ROOT: &str = "GOLDFINCH_REMOTE_STARTUP_TEST";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || {
            for mut stream in listener.incoming().take(2).flatten() {
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = Vec::new();
                let mut chunk = [0; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    let size = stream.read(&mut chunk).unwrap();
                    if size == 0 {
                        break;
                    }
                    request.extend_from_slice(&chunk[..size]);
                }
                let request = String::from_utf8_lossy(&request);
                if proxy && request.starts_with("POST /api/controller ") {
                    stream
                        .write_all(
                            b"HTTP/1.1 302 Found\r\nLocation: /login\r\nAccess-Control-Allow-Origin: http://tauri.localhost\r\nAccess-Control-Allow-Credentials: true\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        )
                        .unwrap();
                    continue;
                }
                let body = if request.starts_with("POST /api/controller ") {
                    r#"{"id":"fixture"}"#
                } else if request.starts_with("GET /api/events?controller=fixture ") {
                    "event: foundation-state\ndata: {}\n\n"
                } else if proxy && request.starts_with("GET /login ") {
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
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        run_remote_fixture(&root, endpoint);
        return;
    }

    let root = isolated::root("goldfinch-remote-startup");
    let executable = root.join("remote-startup-test.exe");
    fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
    let frontend = root.join("package").join("app").join("frontend");
    fs::create_dir_all(&frontend).unwrap();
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
    .unwrap();
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        test_name,
        Duration::from_secs(30),
        Some(&environment),
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    let snapshot: serde_json::Value =
        serde_json::from_str(&observed.expect("Remote startup was not observed")).unwrap();
    assert_eq!(snapshot["snapshot"]["phase"], "ready");
    assert!(
        snapshot["snapshot"]["endpoint"]
            .as_str()
            .unwrap()
            .starts_with("http://127.0.0.1:")
    );
    assert_eq!(snapshot["mode"], "remote");
    assert_eq!(
        snapshot["outcome"],
        if proxy { "login-hidden" } else { "connected" }
    );
    assert_eq!(snapshot["path"], "/index.html");
}
