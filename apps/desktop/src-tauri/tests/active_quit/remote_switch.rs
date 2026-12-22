use super::*;
use std::{
    net::TcpListener,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

const ROOT: &str = "GOLDFINCH_REMOTE_LOCAL_QUIT_TEST";

#[test]
fn remote_selection_keeps_local_alive_and_guards_quit() {
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        let remote = std::env::var("GOLDFINCH_TEST_REMOTE").unwrap();
        run_test_desktop(
            &root,
            "remote-local-quit",
            "RemoteLocalQuit",
            move |handle| {
                let deadline = Instant::now() + POSITIVE_WAIT;
                let local = ready_endpoint(&handle, deadline);
                eprintln!("Remote-switch fixture: local frontend ready");
                fs::write(worker_root.join("local-endpoint"), &local).unwrap();
                let body = serde_json::json!({ "cwd": worker_root.join("project") }).to_string();
                let open = || post(&local, "/api/conversation/open", &body);
                let response = open();
                assert!(response.contains("202 Accepted"), "{response}");
                let body = response.split_once("\r\n\r\n").unwrap().1;
                let session_id =
                    serde_json::from_str::<serde_json::Value>(body).unwrap()["sessionId"]
                        .as_str()
                        .unwrap()
                        .to_owned();
                wait_for_input(&local, &session_id);
                let window = handle.get_webview_window("main").unwrap();
                window
                .eval(format!(
                    "void window.__TAURI__.core.invoke('plugin:desktop|select_connection', {{connection:{{mode:'remote',endpoint:{}}}}});",
                    serde_json::to_string(&remote).unwrap()
                ))
                .unwrap();
                wait_for_fragment(&window, "remote-ready", deadline);
                eprintln!("Remote-switch fixture: remote frontend ready");
                assert!(get(&local, "/api/conversation/selection").contains("200 OK"));
                bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
                eprintln!("Remote-switch fixture: requested initial quit");
                dialog::dismiss_error("The draft was not saved", deadline);
                wait_for_fragment(&window, "released", deadline);
                assert!(get(&local, "/api/conversation/selection").contains("200 OK"));
                window
                    .eval("window.allowQuit = true; location.hash = 'quit-ready';")
                    .unwrap();
                wait_for_fragment(&window, "quit-ready", deadline);
                bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
                let confirmation = wait_for_dialog();
                eprintln!("Remote-switch fixture: active quit confirmation ready");
                let response = open();
                assert!(
                    response.contains("conversation-admission-closed"),
                    "{response}"
                );
                answer_dialog(confirmation, IDCANCEL);
                loop {
                    if open().contains("202 Accepted") {
                        break;
                    }
                    assert!(
                        Instant::now() < deadline,
                        "Local admission was not restored"
                    );
                    thread::sleep(Duration::from_millis(20));
                }
                wait_for_input(&local, &session_id);
                eprintln!("Remote-switch fixture: local admission restored");
                wait_for_fragment(&window, "released", deadline);
                bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
                answer_dialog(wait_for_dialog(), IDOK);
                let finish_deadline = Instant::now() + POSITIVE_WAIT;
                while Instant::now() < finish_deadline {
                    thread::sleep(Duration::from_millis(100));
                }
                eprintln!(
                    "Quit did not finish; frontend: {:?}; native phase: {:?}",
                    window.url(),
                    handle.state::<Bootstrap>().snapshot().unwrap().phase
                );
                handle.exit(1);
            },
        );
        return;
    }
    run_remote_switch_case();
}

fn wait_for_fragment(window: &tauri::WebviewWindow, fragment: &str, deadline: Instant) {
    while !window
        .url()
        .is_ok_and(|url| url.fragment() == Some(fragment))
    {
        assert!(
            Instant::now() < deadline,
            "Remote frontend did not reach {fragment}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn run_remote_switch_case() {
    let remote = TcpListener::bind("127.0.0.1:0").expect("bind remote fixture listener");
    remote
        .set_nonblocking(true)
        .expect("set remote fixture nonblocking");
    let endpoint = format!(
        "http://{}",
        remote.local_addr().expect("get remote fixture address")
    );
    let stopping = Arc::new(AtomicBool::new(false));
    let server_stopping = Arc::clone(&stopping);
    let server = thread::spawn(move || {
        while !server_stopping.load(Ordering::SeqCst) {
            match remote.accept() {
                Ok((stream, _)) => {
                    thread::spawn(move || answer_remote_request(stream));
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("Remote fixture failed: {error}"),
            }
        }
    });
    let root = isolated::root("goldfinch-remote-local-quit");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    common::guard_payload(&package);
    fs::create_dir_all(root.join("project").join(".pi").join("extensions"))
        .expect("create test extensions directory");
    fs::write(
        root.join("project")
            .join(".pi")
            .join("extensions")
            .join("fixture.js"),
        "export default () => {};",
    )
    .expect("write test extension");
    fs::create_dir_all(package.join("data")).expect("create test data directory");
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(
        package.join("app").join("manifest.json"),
        format!(r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#),
    )
    .expect("write test manifest");
    write_remote_frontend(&package);
    let executable = package.join("remote-local-quit-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy remote switch test executable");
    let mut environment = isolated::environment(&root);
    environment.push(("GOLDFINCH_TEST_REMOTE", endpoint.clone().into()));
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "remote_switch::remote_selection_keeps_local_alive_and_guards_quit",
        CHILD_LIMIT,
        Some(&environment),
    );
    let local = fs::read_to_string(root.join("local-endpoint")).ok();
    let local_closed = local.as_ref().is_some_and(|endpoint| {
        let address: SocketAddr = endpoint
            .trim_start_matches("http://")
            .parse()
            .expect("backend endpoint must contain a socket address");
        TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_err()
    });
    let remote_alive = get(&endpoint, "/ping").contains("200 OK");
    stopping.store(true, Ordering::SeqCst);
    server.join().expect("join remote fixture server");
    assert!(
        status.is_some_and(|status| status.success()),
        "Remote-switch child status: {status:?}\n{output}"
    );
    assert!(local_closed, "Local did not shut down: {output}");
    assert!(remote_alive, "The remote backend stopped: {output}");
    cleanup::cleanup(&root, &output);
}

// An idle preconnection must not delay other requests, and closing before the
// request is read would reset the connection.
fn answer_remote_request(mut stream: TcpStream) {
    // Windows accepted sockets inherit the listener's nonblocking mode.
    if stream.set_nonblocking(false).is_err()
        || stream.set_read_timeout(Some(POSITIVE_WAIT)).is_err()
    {
        return;
    }
    let mut request = Vec::new();
    let mut chunk = [0; 1024];
    while !request.windows(4).any(|window| window == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(length) => request.extend_from_slice(&chunk[..length]),
        }
    }
    let _ =
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
}

fn write_remote_frontend(package: &Path) {
    fs::write(
        package.join("app").join("frontend").join("index.html"),
        r#"<script>
const remote = new URLSearchParams(location.search).get("mode") === "remote";
if (remote) {
  window.allowQuit = false;
  window.addEventListener("goldfinch:prepare-quit", event => {
    void window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
      requestId: event.detail, error: window.allowQuit ? null : "fixture draft failure",
      ...(window.allowQuit ? { localDrafts: 0 } : {})
    });
  });
  window.addEventListener("goldfinch:release-quit", () => { location.hash = "released"; });
  window.addEventListener("goldfinch:settle-quit", async event => {
    let error = null;
    location.hash = "settle-start";
    try {
      const { id, localEndpoint } = event.detail;
      const tokenResponse = await fetch(`${localEndpoint}/api/conversation/editor/quit-token`);
      if (!tokenResponse.ok) throw new Error("Cannot read Local Quit token");
      const { token } = await tokenResponse.json();
      location.hash = "settle-token";
      const finish = await fetch(`${localEndpoint}/api/conversation/editor/finish-quit`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token })
      });
      if (!finish.ok) throw new Error("Cannot finish Local Quit");
      location.hash = "settle-finished";
      await window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", { requestId: id, error });
    } catch (failure) {
      error = String(failure);
      location.hash = "settle-error";
      await window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
        requestId: event.detail.id, error
      });
    }
  });
}
location.hash = remote ? "remote-ready" : "ready";
</script>"#,
    )
    .expect("write remote switch frontend");
}
