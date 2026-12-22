//! Integration tests for exclusive backend session ownership.
#![cfg(windows)]

use std::{
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

use app_lib::session_owner::try_acquire;

#[test]
fn owner_blocks_another_process_until_released() {
    const TEST_NAME: &str = "GOLDFINCH_TEST_OWNER_NAME";
    if let Some(name) = std::env::var_os(TEST_NAME) {
        assert!(try_acquire(name.to_str().unwrap()).unwrap().is_none());
        return;
    }

    let name = format!(
        "Local\\goldfinch-test-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let owner = try_acquire(&name).unwrap().unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "owner_blocks_another_process_until_released"])
        .env(TEST_NAME, &name)
        .output()
        .unwrap();
    assert!(
        output.status.success()
            && String::from_utf8_lossy(&output.stdout).contains("running 1 test"),
        "second process failed: {}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    drop(owner);
    assert!(try_acquire(&name).unwrap().is_some());
}

#[test]
fn rejects_nul_in_owner_name() {
    assert!(try_acquire("Local\\goldfinch\0other").is_err());
}
