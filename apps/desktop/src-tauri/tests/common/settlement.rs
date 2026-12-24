use super::*;
use windows_sys::Win32::UI::WindowsAndMessaging::{IDCANCEL, IDOK};

#[test]
fn unresponsive_settlement_can_be_canceled_or_force_quit() {
    const ROOT: &str = "GOLDFINCH_SETTLEMENT_QUIT_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        run_test_desktop(&root, "settlement-quit", "SettlementQuit", move |handle| {
            let root = worker_root;
            let deadline = Instant::now() + POSITIVE_WAIT;
            let endpoint = ready_endpoint(&handle, deadline);
            fs::write(root.join("endpoint"), &endpoint).unwrap();
            let force = root.join("force").exists();
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            dialog::choose(
                "The pending send or draft check did not finish",
                if force { IDOK } else { IDCANCEL },
                Some(IDCANCEL),
                deadline,
            );
            if !force {
                let window = handle.get_webview_window("main").unwrap();
                while !window
                    .url()
                    .is_ok_and(|url| url.fragment() == Some("released"))
                {
                    assert!(Instant::now() < deadline, "Editor was not released");
                    thread::sleep(Duration::from_millis(20));
                }
                assert_eq!(
                    handle.state::<Bootstrap>().snapshot().unwrap().phase,
                    StartupPhase::Ready
                );
                fs::write(root.join("canceled"), "yes").unwrap();
                window.eval("window.finishSettlement = true").unwrap();
                bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            }
        });
        return;
    }

    let parent = isolated::parent();
    let template = isolated::root_in(&parent, "goldfinch-settlement-template");
    let version = common::prepare_payload(&template);
    let template_package = template.join("package");
    common::guard_payload(&template_package);
    fs::write(
        template_package
            .join("app")
            .join("frontend")
            .join("index.html"),
        r#"<script>
window.addEventListener("goldfinch:prepare-quit", (event) => {
  void window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
    requestId: event.detail, error: null, localDrafts: 0
  });
});
window.addEventListener("goldfinch:settle-quit", (event) => {
  if (window.finishSettlement) void window.__TAURI__.core.invoke("plugin:desktop|quit_draft_reply", {
    requestId: event.detail.id, error: null
  });
});
window.addEventListener("goldfinch:release-quit", () => { location.hash = "released"; });
location.hash = "ready";
</script>"#,
    )
    .unwrap();
    fs::write(template_package.join("portable"), "").unwrap();
    fs::write(
        template_package.join("app").join("manifest.json"),
        format!(r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#),
    ).unwrap();
    fs::copy(
        std::env::current_exe().unwrap(),
        template_package.join("settlement-quit-test.exe"),
    )
    .unwrap();
    for force in [false, true] {
        let root = isolated::root_in(&parent, "goldfinch-settlement-quit-test");
        common::clone_payload(&template, &root);
        let package = root.join("package");
        if force {
            fs::write(root.join("force"), "yes").unwrap();
        }
        let executable = package.join("settlement-quit-test.exe");
        let environment = isolated::environment(&root);
        let (status, output) = isolated::run_with_env(
            &root,
            &executable,
            ROOT,
            "settlement::unresponsive_settlement_can_be_canceled_or_force_quit",
            CHILD_LIMIT,
            Some(&environment),
        );
        let canceled = root.join("canceled").exists();
        let owner_released = fs::read_to_string(root.join("owner"))
            .is_ok_and(|owner| try_acquire(&owner).unwrap().is_some());
        assert!(status.is_some_and(|status| status.success()), "{output}");
        assert!(force || canceled, "Quit was not canceled: {output}");
        assert!(owner_released, "The backend still holds the owner mutex");
        cleanup::cleanup(&root, &output);
    }
    cleanup::cleanup(&template, "settlement fixture template cleanup");
}
