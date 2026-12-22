//! Desktop-wide shortcut verification requiring exclusive access to the desktop.
#![cfg(windows)]

use std::{
    fs,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    bootstrap::Bootstrap,
    desktop_startup::{close_to_tray, create_owner_window, register_show_shortcut},
    window_owner,
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::{Manager, utils::config::AppDirectoriesOverride};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, MOD_ALT, MOD_NOREPEAT, MOD_SHIFT,
    RegisterHotKey, SendInput, UnregisterHotKey, VK_MENU, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindowVisible, PostMessageW, WM_CLOSE};

#[path = "common/cleanup.rs"]
mod cleanup;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/dialog.rs"]
mod dialog;
#[path = "common/isolated.rs"]
mod isolated;

fn press_shortcut() {
    let keys = [
        (VK_MENU, 0),
        (VK_SHIFT, 0),
        (u16::from(b'G'), 0),
        (u16::from(b'G'), KEYEVENTF_KEYUP),
        (VK_SHIFT, KEYEVENTF_KEYUP),
        (VK_MENU, KEYEVENTF_KEYUP),
    ];
    let inputs: Vec<INPUT> = keys
        .into_iter()
        .map(|(key, flags)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        })
        .collect();
    let count = u32::try_from(inputs.len()).expect("shortcut input count fits u32");
    let size = i32::try_from(std::mem::size_of::<INPUT>()).expect("INPUT size fits i32");
    // SAFETY: The input array is valid for the duration of this call.
    let sent = unsafe { SendInput(count, inputs.as_ptr(), size) };
    if sent != count {
        // SAFETY: Release any keys that may have been pressed by the partial input.
        let released = unsafe { SendInput(3, inputs[3..].as_ptr(), size) };
        panic!("sent {sent} of 6 shortcut inputs; sent {released} of 3 cleanup inputs");
    }
}

fn wait_for(label: &str, condition: impl Fn() -> bool) {
    let deadline = Instant::now() + POSITIVE_WAIT;
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {label}");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
#[ignore = "requires exclusive access to Alt+Shift+G and desktop focus"]
fn shortcut_restores_and_focuses_the_running_window() {
    const ROOT: &str = "GOLDFINCH_SHORTCUT_TEST_ROOT";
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
            .manage(Bootstrap::new(format!(
                "Local\\goldfinch-shortcut-test-{}",
                std::process::id()
            )))
            .on_window_event(close_to_tray)
            .setup(move |app| {
                create_owner_window(app, &config, "Goldfinch.ShortcutTest")?;
                // SAFETY: A null window registers a shortcut for the current thread.
                let reserved = unsafe {
                    RegisterHotKey(
                        std::ptr::null_mut(),
                        1,
                        MOD_ALT | MOD_SHIFT | MOD_NOREPEAT,
                        u32::from(b'G'),
                    )
                };
                assert_ne!(reserved, 0, "reserve the shortcut for the conflict test");
                let error_dialog = thread::spawn(|| {
                    let _exit = ExitOnPanic;
                    let hwnd = dialog::wait_for_text(
                        "Cannot register Alt+Shift+G",
                        Instant::now() + POSITIVE_WAIT,
                    );
                    let hwnd = std::ptr::with_exposed_provenance_mut(hwnd.cast_unsigned());
                    // SAFETY: hwnd is a window returned by the dialog search.
                    wait_for(
                        "visible error dialog",
                        || unsafe { IsWindowVisible(hwnd) } != 0,
                    );
                    // SAFETY: WM_CLOSE has no pointer arguments.
                    assert_ne!(unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) }, 0);
                });
                register_show_shortcut(app);
                error_dialog
                    .join()
                    .expect("observe the shortcut conflict dialog");
                // SAFETY: This thread registered the shortcut above with the same ID.
                assert_ne!(unsafe { UnregisterHotKey(std::ptr::null_mut(), 1) }, 0);
                register_show_shortcut(app);
                let window = app.get_webview_window("main").unwrap();
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    for mode in ["hidden", "minimized", "tray"] {
                        match mode {
                            "minimized" => {
                                window.minimize().unwrap();
                                wait_for("minimized window", || window.is_minimized().unwrap());
                            }
                            "tray" => {
                                window.close().unwrap();
                                wait_for("hidden tray window", || !window.is_visible().unwrap());
                            }
                            _ => {}
                        }
                        press_shortcut();
                        let hwnd = window.hwnd().unwrap().0.expose_provenance().cast_signed();
                        wait_for(mode, || window_owner::is_foreground(hwnd));
                    }
                    fs::write(root.join("verified"), "yes").unwrap();
                    handle.exit(0);
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    let root = isolated::root("goldfinch-shortcut-test");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_ignored_with_env(
        &root,
        &std::env::current_exe().unwrap(),
        ROOT,
        "shortcut_restores_and_focuses_the_running_window",
        CHILD_LIMIT,
        &environment,
    );
    let verified = root.join("verified").is_file();
    assert!(
        status.is_some_and(|status| status.success()) && verified,
        "{output}"
    );
    cleanup::cleanup(&root, &output);
}
