//! Integration tests for locating dialogs owned by the current process.
#![cfg(windows)]

use std::{
    fs,
    path::{Path, PathBuf},
    ptr, thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, FindWindowW, GetWindowThreadProcessId, HWND_BOTTOM,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos,
};

#[path = "common/cleanup.rs"]
mod cleanup;
#[path = "common/dialog.rs"]
mod dialog;
#[path = "common/isolated.rs"]
mod isolated;

struct TestWindow(isize);

impl TestWindow {
    fn new(title: &str) -> Self {
        let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
        let title: Vec<u16> = title.encode_utf16().chain([0]).collect();
        // SAFETY: Both strings are null-terminated and the optional handles are null.
        let window = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                title.as_ptr(),
                0,
                0,
                0,
                1,
                1,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        assert!(!window.is_null(), "create dialog-lookup window");
        Self(window.expose_provenance().cast_signed())
    }
}

impl Drop for TestWindow {
    fn drop(&mut self) {
        // SAFETY: The window was created on this thread and is destroyed once here.
        unsafe { DestroyWindow(ptr::with_exposed_provenance_mut(self.0.cast_unsigned())) };
    }
}

fn title(root: &Path) -> String {
    format!("Goldfinch isolated dialog search {}", root.display())
}

#[test]
fn finds_own_window_when_another_process_has_the_same_title() {
    const ROOT: &str = "GOLDFINCH_DIALOG_LOOKUP_TEST_ROOT";
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let _window = TestWindow::new(&title(&root));
        fs::write(root.join("ready"), std::process::id().to_string()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !root.join("done").exists() {
            assert!(
                Instant::now() < deadline,
                "Parent did not finish dialog lookup"
            );
            thread::sleep(Duration::from_millis(20));
        }
        return;
    }

    let root = isolated::root("goldfinch-dialog-lookup");
    let title = title(&root);
    let own = TestWindow::new(&title);
    let child_root = root.clone();
    let executable = std::env::current_exe().unwrap();
    let child = thread::spawn(move || {
        isolated::run(
            &child_root,
            &executable,
            ROOT,
            "finds_own_window_when_another_process_has_the_same_title",
            Duration::from_secs(20),
        )
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    let child_id = loop {
        if let Some(id) = fs::read_to_string(root.join("ready"))
            .ok()
            .and_then(|value| value.parse::<u32>().ok())
        {
            break Some(id);
        }
        if Instant::now() >= deadline {
            break None;
        }
        thread::sleep(Duration::from_millis(20));
    };
    let observation = child_id.map(|_| {
        // SAFETY: The handle identifies our live window; no position or size is read from pointers.
        let positioned = unsafe {
            SetWindowPos(
                ptr::with_exposed_provenance_mut(own.0.cast_unsigned()),
                HWND_BOTTOM,
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            )
        };
        let wide: Vec<u16> = title.encode_utf16().chain([0]).collect();
        // SAFETY: The title is null-terminated and the optional class pointer is null.
        let first = unsafe { FindWindowW(ptr::null(), wide.as_ptr()) };
        let mut first_process = 0;
        // SAFETY: The output points to writable process-ID storage.
        unsafe { GetWindowThreadProcessId(first, &raw mut first_process) };
        (positioned, first_process, dialog::find_own_window(&title))
    });
    let finished = fs::write(root.join("done"), b"done");
    let outcome = child.join();
    let output = outcome.as_ref().map_or("", |(_, output)| output.as_str());
    cleanup::cleanup(&root, output);

    let (status, output) = outcome.expect("Dialog fixture thread failed");
    assert!(
        finished.is_ok(),
        "Cannot finish dialog fixture: {finished:?}"
    );
    assert!(status.is_some_and(|status| status.success()), "{output}");
    let child_id = child_id.expect("Child window did not start");
    let (positioned, first_process, found) = observation.unwrap();
    assert_ne!(positioned, 0);
    assert_eq!(first_process, child_id);
    assert_eq!(found.unwrap(), Some(own.0));
}
