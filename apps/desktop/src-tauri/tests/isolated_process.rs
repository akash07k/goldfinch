//! Tests that isolated native fixtures own their complete process tree.
#![cfg(windows)]

use std::{fs, path::PathBuf, process::Command, thread, time::Duration};

use windows_sys::Win32::{
    Foundation::{CloseHandle, WAIT_OBJECT_0},
    System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
};

#[path = "common/cleanup.rs"]
mod cleanup;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/isolated.rs"]
mod isolated;

use deadlines::{CHILD_LIMIT, POSITIVE_WAIT};

const ROOT: &str = "GOLDFINCH_PROCESS_TREE_TEST_ROOT";
const GRANDCHILD: &str = "GOLDFINCH_PROCESS_TREE_TEST_GRANDCHILD";

#[test]
fn timeout_stops_descendants_before_fixture_cleanup() {
    if let Some(root) = std::env::var_os(GRANDCHILD) {
        fs::write(
            PathBuf::from(root).join("grandchild-pid"),
            std::process::id().to_string(),
        )
        .expect("write grandchild process ID");
        thread::sleep(CHILD_LIMIT);
        return;
    }
    if let Some(root) = std::env::var_os(ROOT) {
        let child = Command::new(std::env::current_exe().expect("locate test executable"))
            .args([
                "--exact",
                "timeout_stops_descendants_before_fixture_cleanup",
            ])
            .env(GRANDCHILD, &root)
            .spawn()
            .expect("spawn fixture grandchild");
        thread::sleep(CHILD_LIMIT);
        let _ = child;
        return;
    }

    let root = isolated::root("goldfinch-process-tree");
    // The limit must expire, but only after both processes have started.
    let (status, output) = isolated::run(
        &root,
        &std::env::current_exe().expect("locate test executable"),
        ROOT,
        "timeout_stops_descendants_before_fixture_cleanup",
        Duration::from_secs(10),
    );
    assert!(status.is_none(), "fixture did not time out:\n{output}");
    assert!(output.contains("exceeded its"), "{output}");
    let pid = fs::read_to_string(root.join("grandchild-pid"))
        .unwrap_or_else(|error| panic!("grandchild was not started: {error}\n{output}"))
        .parse::<u32>()
        .expect("grandchild PID must be numeric");
    // SAFETY: The PID was written by the fixture, and the process handle is read and closed.
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if !handle.is_null() {
        // SAFETY: handle is a live process handle and the timeout is bounded.
        let state = unsafe {
            WaitForSingleObject(
                handle,
                u32::try_from(POSITIVE_WAIT.as_millis()).expect("wait fits in u32"),
            )
        };
        // SAFETY: handle is owned by this test and closed exactly once.
        unsafe { CloseHandle(handle) };
        assert_eq!(
            state, WAIT_OBJECT_0,
            "grandchild process did not stop with its fixture"
        );
    }
    cleanup::cleanup(&root, &output);
}
