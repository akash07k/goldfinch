#![allow(
    dead_code,
    reason = "Each integration test uses a subset of the shared helpers"
)]

use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[path = "temp.rs"]
mod temp;

pub(crate) fn parent() -> PathBuf {
    temp::root()
}

pub(crate) fn root(label: &str) -> PathBuf {
    root_in(&parent(), label)
}

pub(crate) fn root_in(parent: &Path, label: &str) -> PathBuf {
    let path = parent.join(format!(
        "{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos()
    ));
    fs::create_dir(&path).expect("create isolated test root");
    path
}

pub(crate) fn environment(root: &Path) -> Vec<(&'static str, OsString)> {
    let home = root.join("home");
    let agent = home.join("agent");
    let temp = root.join("temp");
    fs::create_dir_all(&agent).expect("create isolated agent directory");
    fs::create_dir_all(&temp).expect("create isolated temporary directory");
    vec![
        (
            "PATH",
            std::env::var_os("PATH").expect("PATH is required on Windows"),
        ),
        (
            "SYSTEMROOT",
            std::env::var_os("SYSTEMROOT").expect("SYSTEMROOT is required on Windows"),
        ),
        (
            "SYSTEMDRIVE",
            std::env::var_os("SYSTEMDRIVE").expect("SYSTEMDRIVE is required on Windows"),
        ),
        (
            "WINDIR",
            std::env::var_os("WINDIR").expect("WINDIR is required on Windows"),
        ),
        ("HOME", home.clone().into_os_string()),
        ("USERPROFILE", home.clone().into_os_string()),
        ("APPDATA", home.clone().into_os_string()),
        ("PROGRAMDATA", home.clone().into_os_string()),
        ("LOCALAPPDATA", home.into_os_string()),
        ("PI_CODING_AGENT_DIR", agent.into_os_string()),
        ("PI_OFFLINE", OsString::from("1")),
        ("TEMP", temp.clone().into_os_string()),
        ("TMP", temp.into_os_string()),
    ]
}

pub(crate) fn run(
    root: &Path,
    executable: &Path,
    root_env: &str,
    test: &str,
    timeout: Duration,
) -> (Option<ExitStatus>, String) {
    run_with_env(root, executable, root_env, test, timeout, None)
}

pub(crate) fn run_with_env(
    root: &Path,
    executable: &Path,
    root_env: &str,
    test: &str,
    timeout: Duration,
    environment: Option<&[(&str, OsString)]>,
) -> (Option<ExitStatus>, String) {
    run_test(
        root,
        executable,
        root_env,
        test,
        timeout,
        environment,
        TestMode::Normal,
    )
}

pub(crate) fn run_ignored_with_env(
    root: &Path,
    executable: &Path,
    root_env: &str,
    test: &str,
    timeout: Duration,
    environment: &[(&str, OsString)],
) -> (Option<ExitStatus>, String) {
    run_test(
        root,
        executable,
        root_env,
        test,
        timeout,
        Some(environment),
        TestMode::Ignored,
    )
}

#[derive(Clone, Copy)]
enum TestMode {
    Normal,
    Ignored,
}

fn run_test(
    root: &Path,
    executable: &Path,
    root_env: &str,
    test: &str,
    timeout: Duration,
    environment: Option<&[(&str, OsString)]>,
    mode: TestMode,
) -> (Option<ExitStatus>, String) {
    let output_path = root.join("child-output.txt");
    let output = fs::File::create(&output_path).expect("create child test output");
    let mut command = Command::new(executable);
    if let Some(environment) = environment {
        command
            .env_clear()
            .current_dir(root)
            .envs(environment.iter().map(|(key, value)| (*key, value)));
    }
    let mut child = command
        .args(["--exact", test, "--nocapture"])
        .args(match mode {
            TestMode::Normal => &[][..],
            TestMode::Ignored => &["--ignored"][..],
        })
        .env(root_env, root)
        .stdout(Stdio::from(
            output.try_clone().expect("clone child output file"),
        ))
        .stderr(Stdio::from(output))
        .spawn()
        .expect("spawn isolated test process");
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait().expect("check isolated child status") {
            break Some(status);
        }
        if Instant::now() >= deadline {
            child.kill().expect("stop timed-out isolated child");
            child.wait().expect("reap timed-out isolated child");
            break None;
        }
        thread::sleep(Duration::from_millis(50));
    };
    (
        status,
        fs::read_to_string(output_path).expect("read isolated child output"),
    )
}
