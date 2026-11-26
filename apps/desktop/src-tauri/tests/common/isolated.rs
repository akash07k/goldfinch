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

pub fn root(label: &str) -> PathBuf {
    root_in(&std::env::temp_dir(), label)
}

pub fn root_in(parent: &Path, label: &str) -> PathBuf {
    let path = parent.join(format!(
        "{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&path).unwrap();
    path
}

pub fn environment(root: &Path) -> Vec<(&'static str, OsString)> {
    let home = root.join("home");
    let agent = home.join("agent");
    let temp = root.join("temp");
    fs::create_dir_all(&agent).unwrap();
    fs::create_dir_all(&temp).unwrap();
    vec![
        ("PATH", std::env::var_os("PATH").unwrap()),
        ("SYSTEMROOT", std::env::var_os("SYSTEMROOT").unwrap()),
        ("SYSTEMDRIVE", std::env::var_os("SYSTEMDRIVE").unwrap()),
        ("WINDIR", std::env::var_os("WINDIR").unwrap()),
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

pub fn run(
    root: &Path,
    executable: &Path,
    root_env: &str,
    test: &str,
    timeout: Duration,
) -> (Option<ExitStatus>, String) {
    run_with_env(root, executable, root_env, test, timeout, None)
}

pub fn run_with_env(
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
        false,
    )
}

pub fn run_ignored_with_env(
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
        true,
    )
}

fn run_test(
    root: &Path,
    executable: &Path,
    root_env: &str,
    test: &str,
    timeout: Duration,
    environment: Option<&[(&str, OsString)]>,
    ignored: bool,
) -> (Option<ExitStatus>, String) {
    let output_path = root.join("child-output.txt");
    let output = fs::File::create(&output_path).unwrap();
    let mut command = Command::new(executable);
    if let Some(environment) = environment {
        command
            .env_clear()
            .current_dir(root)
            .envs(environment.iter().map(|(key, value)| (*key, value)));
    }
    let mut child = command
        .args(["--exact", test, "--nocapture"])
        .args(if ignored { &["--ignored"][..] } else { &[] })
        .env(root_env, root)
        .stdout(Stdio::from(output.try_clone().unwrap()))
        .stderr(Stdio::from(output))
        .spawn()
        .unwrap();
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break Some(status);
        }
        if Instant::now() >= deadline {
            child.kill().unwrap();
            child.wait().unwrap();
            break None;
        }
        thread::sleep(Duration::from_millis(50));
    };
    (status, fs::read_to_string(output_path).unwrap())
}
