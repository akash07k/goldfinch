//! Integration tests for the native quit confirmation dialog.
#![cfg(windows)]

use std::{
    fs,
    mem::size_of,
    path::PathBuf,
    ptr, thread,
    time::{Duration, Instant},
};

use app_lib::{control_message::QuitSession, desktop_startup::confirm_active_quit};
use tauri::{Manager, WebviewWindowBuilder, utils::config::AppDirectoriesOverride};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DM_GETDEFID, FindWindowW, GUITHREADINFO, GetDlgItem, GetGUIThreadInfo,
    GetWindowThreadProcessId, IDCANCEL, PostMessageW, SendMessageW, WM_COMMAND,
};

#[path = "common/cleanup.rs"]
mod cleanup;
#[path = "common/isolated.rs"]
mod isolated;

fn drive_quit_dialog() -> (u16, bool, bool) {
    let title: Vec<u16> = "Quit Goldfinch?".encode_utf16().chain([0]).collect();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        // SAFETY: The title is null-terminated and the optional class pointer is null.
        let dialog = unsafe { FindWindowW(ptr::null(), title.as_ptr()) };
        let mut pid = 0;
        // SAFETY: The output points to writable process-ID storage.
        let thread_id = unsafe { GetWindowThreadProcessId(dialog, &raw mut pid) };
        if !dialog.is_null() && pid == std::process::id() {
            // SAFETY: The message has no pointer arguments and targets the observed dialog.
            let default = unsafe { SendMessageW(dialog, DM_GETDEFID, 0, 0) };
            let default_id = u16::try_from(default.cast_unsigned() & 0xffff)
                .expect("masked default button ID must fit in u16");
            // SAFETY: The dialog handle and button identifier are passed by value.
            let cancel = unsafe { GetDlgItem(dialog, IDCANCEL) };
            let focus_deadline = Instant::now() + Duration::from_secs(2);
            let focused_cancel = loop {
                let mut info = GUITHREADINFO {
                    cbSize: u32::try_from(size_of::<GUITHREADINFO>())
                        .expect("GUI thread info size must fit in u32"),
                    ..Default::default()
                };
                // SAFETY: The structure has the required size and is writable.
                let has_info = unsafe { GetGUIThreadInfo(thread_id, &raw mut info) } != 0;
                if has_info && !cancel.is_null() && info.hwndFocus == cancel {
                    break true;
                }
                if Instant::now() >= focus_deadline {
                    break false;
                }
                thread::sleep(Duration::from_millis(20));
            };
            // SAFETY: This posts a command without pointers to the observed dialog.
            let posted = unsafe {
                PostMessageW(
                    dialog,
                    WM_COMMAND,
                    usize::try_from(IDCANCEL).expect("cancel command ID must fit in usize"),
                    0,
                )
            } != 0;
            return (default_id, focused_cancel, posted);
        }
        assert!(Instant::now() < deadline, "Quit dialog did not appear");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn hidden_window_confirmation_defaults_to_cancel() {
    const ROOT: &str = "GOLDFINCH_QUIT_DIALOG_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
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
            .setup(move |app| {
                WebviewWindowBuilder::from_config(app, &config)?.build()?;
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let driver = thread::spawn(drive_quit_dialog);
                    let confirmed = confirm_active_quit(
                        &handle,
                        &[QuitSession {
                            session_id: "fixture".into(),
                            cwd: "isolated folder".into(),
                            name: None,
                            queued: false,
                        }],
                        None,
                    );
                    let (default_id, focused_cancel, posted) = driver.join().unwrap();
                    let visible = handle
                        .get_webview_window("main")
                        .unwrap()
                        .is_visible()
                        .unwrap();
                    fs::write(
                        root.join("result.json"),
                        serde_json::json!({
                            "confirmed": confirmed.unwrap(), "default": default_id,
                            "focusedCancel": focused_cancel, "posted": posted, "visible": visible
                        })
                        .to_string(),
                    )
                    .unwrap();
                    handle.exit(0);
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    let root = isolated::root("goldfinch-quit-dialog-test");
    let (status, output) = isolated::run(
        &root,
        &std::env::current_exe().unwrap(),
        ROOT,
        "hidden_window_confirmation_defaults_to_cancel",
        Duration::from_secs(30),
    );
    let result = fs::read_to_string(root.join("result.json")).ok();
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    let result: serde_json::Value =
        serde_json::from_str(&result.expect("dialog was not observed")).unwrap();
    assert_eq!(result["confirmed"], false);
    assert_eq!(result["default"], IDCANCEL);
    assert_eq!(result["focusedCancel"], true);
    assert_eq!(result["posted"], true);
    assert_eq!(result["visible"], true);
}
