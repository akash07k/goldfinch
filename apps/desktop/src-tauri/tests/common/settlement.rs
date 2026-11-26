use super::*;
use windows_sys::Win32::UI::WindowsAndMessaging::{IDNO, IDYES};

#[test]
fn unresponsive_settlement_can_be_canceled_or_force_quit() {
    const ROOT: &str = "GOLDFINCH_SETTLEMENT_QUIT_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        run_test_desktop(&root, "settlement-quit", "SettlementQuit", move |handle| {
            let root = worker_root;
            let deadline = Instant::now() + Duration::from_secs(30);
            let endpoint = ready_endpoint(&handle, deadline);
            fs::write(root.join("endpoint"), &endpoint).unwrap();
            let force = root.join("force").exists();
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            dialog::choose(
                "The pending send or draft check did not finish",
                if force { IDYES } else { IDNO },
                Some(IDNO),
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

    for force in [false, true] {
        let root = isolated::root("goldfinch-settlement-quit-test");
        let version = common::prepare_payload(&root);
        let package = root.join("package");
        common::guard_payload(&package);
        if force {
            fs::write(root.join("force"), "yes").unwrap();
        }
        fs::write(
            package.join("app").join("frontend").join("index.html"),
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
        fs::create_dir_all(root.join("home").join("agent")).unwrap();
        fs::write(package.join("portable"), "").unwrap();
        fs::write(
            package.join("app").join("manifest.json"),
            format!(r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#),
        ).unwrap();
        let executable = package.join("settlement-quit-test.exe");
        fs::copy(std::env::current_exe().unwrap(), &executable).unwrap();
        let environment = isolated::environment(&root);
        let (status, output) = isolated::run_with_env(
            &root,
            &executable,
            ROOT,
            "settlement::unresponsive_settlement_can_be_canceled_or_force_quit",
            Duration::from_secs(45),
            Some(&environment),
        );
        let canceled = root.join("canceled").exists();
        let owner_released = fs::read_to_string(root.join("owner"))
            .ok()
            .is_some_and(|owner| try_acquire(&owner).unwrap().is_some());
        cleanup::cleanup(&root, &output);
        assert!(status.is_some_and(|status| status.success()), "{output}");
        assert!(force || canceled, "Quit was not canceled: {output}");
        assert!(owner_released, "The backend still holds the owner mutex");
    }
}
