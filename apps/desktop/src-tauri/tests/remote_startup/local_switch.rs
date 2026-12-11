use super::*;
use std::net::{SocketAddr, TcpStream};

fn run_without_local_backend(test: &str, script: &str) -> (Option<String>, Option<String>, String) {
    let root = isolated::root("goldfinch-remote-only");
    let package = root.join("package");
    let frontend = package.join("app").join("frontend");
    fs::create_dir_all(&frontend).expect("create remote-only frontend directory");
    fs::write(
        frontend.join("index.html"),
        format!("<script>{script}</script>"),
    )
    .expect("write remote-only frontend");
    let executable = package.join("remote-only-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy remote-only test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        "GOLDFINCH_REMOTE_STARTUP_TEST",
        test,
        Duration::from_secs(30),
        Some(&environment),
    );
    let observed = fs::read_to_string(root.join("observed.json")).ok();
    let ready = fs::read_to_string(root.join("local-ready.json")).ok();
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    (observed, ready, output)
}

#[test]
fn failed_local_start_keeps_the_remote_selection() {
    if let Some(root) = std::env::var_os("GOLDFINCH_REMOTE_STARTUP_TEST") {
        run_remote_fixture(&PathBuf::from(root), "http://127.0.0.1:1".into());
        return;
    }
    let (observed, _, output) = run_without_local_backend(
        "local_switch::failed_local_start_keeps_the_remote_selection",
        r#"(async () => {
          let outcome = "unexpected-success";
          try { await window.__TAURI__.core.invoke("plugin:desktop|prepare_local_backend"); }
          catch (error) { outcome = `local-start-failed: ${String(error)}`; }
          await window.__TAURI__.core.invoke("observe_remote", {
            mode: "remote", outcome, path: location.pathname
          });
        })();"#,
    );
    let value: serde_json::Value =
        serde_json::from_str(&observed.unwrap_or_else(|| panic!("No result: {output}"))).unwrap();
    assert!(
        value["outcome"]
            .as_str()
            .unwrap()
            .starts_with("local-start-failed:")
    );
    assert_eq!(value["snapshot"]["phase"], "ready");
    assert_eq!(value["snapshot"]["endpoint"], "http://127.0.0.1:1");
}

#[test]
fn remote_quit_without_local_still_settles_drafts() {
    if let Some(root) = std::env::var_os("GOLDFINCH_REMOTE_STARTUP_TEST") {
        run_remote_fixture(&PathBuf::from(root), "http://127.0.0.1:1".into());
        return;
    }
    let (observed, ready, output) = run_without_local_backend(
        "local_switch::remote_quit_without_local_still_settles_drafts",
        r#"for (const phase of ["prepare", "settle"]) {
          window.addEventListener(`goldfinch:${phase}-quit`, async event => {
            if (phase === "settle") await window.__TAURI__.core.invoke("observe_local_ready");
            await window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
              requestId: event.detail, error: null,
              ...(phase === "prepare" ? { localDrafts: 0 } : {})
            });
          });
        }
        (async () => {
          try { await window.__TAURI__.core.invoke("request_test_quit"); }
          catch (error) {
            await window.__TAURI__.core.invoke("observe_remote", {
              mode: "remote", outcome: `error: ${String(error)}`, path: location.pathname
            });
          }
        })();"#,
    );
    assert!(
        observed.is_none(),
        "Remote Quit failed: {observed:?}\n{output}"
    );
    let value: serde_json::Value =
        serde_json::from_str(&ready.unwrap_or_else(|| panic!("No remote snapshot: {output}")))
            .unwrap();
    assert_eq!(value["phase"], "ready");
    assert_eq!(value["endpoint"], "http://127.0.0.1:1");
}

#[test]
fn unreachable_remote_can_switch_to_desktop_owned_local() {
    const ROOT: &str = "GOLDFINCH_REMOTE_STARTUP_TEST";
    if let Some(root) = std::env::var_os(ROOT) {
        run_remote_fixture(&PathBuf::from(root), "http://127.0.0.1:1".into());
        return;
    }

    let root = isolated::root("goldfinch-remote-to-local");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    common::guard_payload(&package);
    fs::create_dir_all(package.join("data")).unwrap();
    fs::write(package.join("portable"), "").unwrap();
    fs::write(
        package.join("app").join("manifest.json"),
        format!(r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#),
    )
    .unwrap();
    fs::write(
        package.join("app").join("frontend").join("index.html"),
        r#"<script>
(async () => {
  const core = window.__TAURI__.core;
  const params = new URLSearchParams(location.search);
  try {
    if (params.get("mode") === "remote") {
      await core.invoke("plugin:desktop|prepare_local_backend");
      localStorage.setItem("goldfinch.desktop.connection", JSON.stringify({mode: "local"}));
      await core.invoke("plugin:desktop|select_connection", {connection: {mode: "local"}});
      return;
    }
    const endpoint = params.get("backend");
    window.addEventListener("goldfinch:prepare-quit", event => {
      void core.invoke("plugin:desktop|quit_draft_reply", {requestId: event.detail, error: null, localDrafts: 0});
    });
    window.addEventListener("goldfinch:settle-quit", async event => {
      if (typeof event.detail !== "object" || event.detail.localEndpoint !== endpoint) {
        await core.invoke("observe_remote", {
          mode: "local", outcome: "missing Local Quit endpoint", path: location.pathname
        });
        return;
      }
      const tokenResponse = await fetch(`${endpoint}/api/conversation/editor/quit-token`);
      const { token } = await tokenResponse.json();
      const finish = await fetch(`${endpoint}/api/conversation/editor/finish-quit`, {
        method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({token})
      });
      await core.invoke("plugin:desktop|quit_draft_reply", {
        requestId: event.detail.id, error: finish.ok ? null : "Cannot finish Local Quit"
      });
    });
    await core.invoke("observe_local_ready");
    await core.invoke("request_test_quit");
  } catch (error) {
    await core.invoke("observe_remote", {
      mode: params.get("mode") || "local", outcome: `error: ${String(error)}`, path: location.pathname
    });
  }
})();
</script>"#,
    )
    .unwrap();
    let executable = package.join("remote-to-local-test.exe");
    fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "local_switch::unreachable_remote_can_switch_to_desktop_owned_local",
        Duration::from_secs(45),
        Some(&environment),
    );
    let observed = fs::read_to_string(root.join("local-ready.json")).ok();
    let failure = fs::read_to_string(root.join("observed.json")).ok();
    let local_closed = observed.as_ref().is_some_and(|content| {
        let value: serde_json::Value = serde_json::from_str(content).unwrap();
        let endpoint = value["endpoint"].as_str().unwrap();
        let address: SocketAddr = endpoint.trim_start_matches("http://").parse().unwrap();
        TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_err()
    });
    cleanup::cleanup(&root, &output);
    assert!(
        status.is_some_and(|status| status.success()),
        "{output}\n{failure:?}"
    );
    assert!(
        failure.is_none(),
        "Remote-to-Local fixture failed: {failure:?}\n{output}"
    );
    let snapshot: serde_json::Value = serde_json::from_str(
        &observed
            .unwrap_or_else(|| panic!("Local readiness was not observed: {failure:?}\n{output}")),
    )
    .unwrap();
    assert_eq!(snapshot["phase"], "ready");
    assert!(local_closed, "The desktop-owned backend did not stop");
}
