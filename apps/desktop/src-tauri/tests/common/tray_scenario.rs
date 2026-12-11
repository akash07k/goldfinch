use super::*;

const ROOT: &str = "GOLDFINCH_TRAY_TEST_ROOT";

pub(super) fn run_cases() {
    for mode in ["success", "delayed", "failure", "timeout"] {
        let root = isolated::root("goldfinch-tray-test");
        let version = common::prepare_payload(&root);
        let package = root.join("package");
        if matches!(mode, "failure" | "timeout") {
            fs::write(root.join("draft-failure"), b"fail once").expect("select draft failure");
        }
        if mode == "timeout" {
            fs::write(root.join("draft-timeout"), b"do not reply").expect("select draft timeout");
        }
        fs::create_dir_all(package.join("data")).expect("create test data directory");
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
        }
        common::guard_payload(&package);
        fs::write(package.join("portable"), "").expect("mark test package portable");
        fs::write(
            package.join("app").join("manifest.json"),
            format!(
                r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
            ),
        )
        .expect("write test manifest");
        let executable = package.join("tray-test.exe");
        fs::copy(
            std::env::current_exe().expect("locate current test executable"),
            &executable,
        )
        .expect("copy tray test executable");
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
            .is_some_and(|name| try_acquire(name).expect("check owner mutex").is_some());
        let listener_closed = endpoint.as_ref().is_some_and(|endpoint| {
            let address: SocketAddr = endpoint
                .trim_start_matches("http://")
                .parse()
                .expect("backend endpoint must contain a socket address");
            TcpStream::connect_timeout(&address, Duration::from_millis(200)).is_err()
        });
        cleanup::cleanup(&root, &output);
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
    }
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
