//! Integration tests for managed backend child processes.
#![cfg(windows)]

use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    process::{Command, ExitStatus},
    sync::mpsc,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use app_lib::{
    backend_attempt::{BackendAttempt, BackendEvent, BackendLaunch},
    backend_child::BackendChild,
    control_message::ParentControl,
    control_pipe::{ControlPipe, interrupt_pending_accept},
    control_reader::{ControlEvent, ControlReader},
    session_owner::try_acquire,
    startup_handshake::{HandshakeAction, StartupHandshake},
};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/isolated.rs"]
mod isolated;

fn unique() -> String {
    format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos()
    )
}

#[test]
fn startup_timeout_stops_the_child_and_observes_its_exit() {
    let id = unique();
    let root = isolated::root("goldfinch-timeout-test");
    let script = root.join("waiting.js");
    fs::write(&script, "setInterval(() => {}, 1000);").unwrap();
    let mut attempt = BackendAttempt::spawn(
        BackendLaunch {
            executable: bun(),
            arguments: vec!["--no-install".into(), script.into_os_string()],
            pi_resources: root.join("pi"),
            owner: format!("Local\\goldfinch-test-{id}"),
            pipe: format!(r"\\.\pipe\goldfinch-test-{id}"),
            data_root: root.to_str().unwrap().into(),
            run_directory: root.to_str().unwrap().into(),
            run_id: "timeout-test".into(),
            sounds_directory: root.to_str().unwrap().into(),
            frontend_directory: root.to_str().unwrap().into(),
            app_version: "0.1.0".into(),
        },
        Duration::from_millis(100),
    )
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut timed_out = false;
    loop {
        assert!(Instant::now() < deadline, "Backend timeout did not settle");
        match attempt.poll().unwrap() {
            Some(BackendEvent::TimedOut {
                termination_error,
                stage,
            }) => {
                assert!(termination_error.is_none());
                assert_eq!(stage, "waiting for owner");
                timed_out = true;
            }
            Some(BackendEvent::Exited { status, forced, .. }) => {
                assert!(timed_out && forced && !status.success());
                break;
            }
            None => thread::sleep(Duration::from_millis(10)),
            _ => panic!("Unexpected startup event"),
        }
    }
    fs::remove_dir_all(root).unwrap();
}

fn backend() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .join("main.ts")
        .canonicalize()
        .expect("backend entry point must exist")
}

fn bun() -> PathBuf {
    let output = Command::new("bun")
        .args(["-p", "process.execPath"])
        .output()
        .expect("run Bun to locate its executable");
    assert!(output.status.success(), "Bun failed: {:?}", output.status);
    PathBuf::from(
        String::from_utf8(output.stdout)
            .expect("Bun path must be UTF-8")
            .trim(),
    )
}

fn wait_for_exit(child: &mut BackendChild) -> ExitStatus {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait().expect("poll backend child") {
            return status;
        }
        if Instant::now() >= deadline {
            child
                .terminate()
                .expect("terminate timed-out backend child");
            child.wait().expect("reap timed-out backend child");
            panic!("Backend did not exit within the test deadline");
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn supplies_bundled_resources_without_overriding_configured_pi_path() {
    const ISOLATED: &str = "GOLDFINCH_RESOURCE_ENV_TEST_ROOT";
    if let Some(root) = std::env::var_os(ISOLATED) {
        let root = PathBuf::from(root);
        let script = root.join("environment.js");
        fs::write(
            &script,
            r#"if (process.env.GOLDFINCH_PI_RESOURCES !== process.env.EXPECT_BUNDLED ||
    process.env.PI_PACKAGE_DIR !== process.env.EXPECT_PI) {
  throw new Error("Incorrect Pi resource environment");
}"#,
        )
        .unwrap();
        let mut child = BackendChild::spawn(
            &bun(),
            &["--no-install".into(), script.into_os_string()],
            "unused-owner",
            r"\\.\pipe\unused",
            Some(&root.join("pi")),
        )
        .unwrap();
        assert!(wait_for_exit(&mut child).success());
        assert_eq!(child.collect_output().unwrap(), Vec::<u8>::new());
        return;
    }

    for configured in [None, Some(false), Some(true)] {
        let root = isolated::root("goldfinch-resource-env-isolated");
        fs::copy(bun(), root.join("bun.exe")).unwrap();
        let mut environment = isolated::environment(&root);
        let path = environment
            .iter_mut()
            .find(|(name, _)| *name == "PATH")
            .unwrap();
        path.1 = std::env::join_paths(
            std::iter::once(root.clone()).chain(std::env::split_paths(&path.1)),
        )
        .unwrap();
        let bundled = root.join("pi").into_os_string();
        let selected = if configured == Some(true) {
            root.join("custom-pi").into_os_string()
        } else {
            bundled.clone()
        };
        environment.push(("EXPECT_BUNDLED", bundled));
        environment.push(("EXPECT_PI", selected.clone()));
        if let Some(custom) = configured {
            environment.push(("PI_PACKAGE_DIR", if custom { selected } else { "".into() }));
        }
        let (status, output) = isolated::run_with_env(
            &root,
            &std::env::current_exe().unwrap(),
            ISOLATED,
            "supplies_bundled_resources_without_overriding_configured_pi_path",
            Duration::from_secs(30),
            Some(&environment),
        );
        cleanup::cleanup(&root, &output);
        assert!(status.is_some_and(|status| status.success()), "{output}");
    }
}

fn run_real_child_isolated() {
    const ISOLATED: &str = "GOLDFINCH_REAL_CHILD_TEST_ROOT";
    let root = isolated::root("goldfinch-real-child-isolated");
    fs::copy(bun(), root.join("bun.exe")).expect("copy Bun into isolated test root");
    let mut environment = isolated::environment(&root);
    let path = environment
        .iter_mut()
        .find(|(name, _)| *name == "PATH")
        .expect("isolated environment must include PATH");
    path.1 =
        std::env::join_paths(std::iter::once(root.clone()).chain(std::env::split_paths(&path.1)))
            .expect("prepend isolated test root to PATH");
    let (status, output) = isolated::run_with_env(
        &root,
        &std::env::current_exe().expect("locate current test executable"),
        ISOLATED,
        "real_child_uses_authenticated_control_and_shuts_down",
        Duration::from_secs(30),
        Some(&environment),
    );
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
}

#[test]
fn real_child_uses_authenticated_control_and_shuts_down() {
    if std::env::var_os("GOLDFINCH_REAL_CHILD_TEST_ROOT").is_none() {
        run_real_child_isolated();
        return;
    }
    let id = unique();
    let root = std::env::temp_dir().join(format!("goldfinch-native-test-{id}"));
    let logs = root.join("logs");
    fs::create_dir_all(&logs).unwrap();
    let backend = backend();
    let path = backend.to_str().unwrap();
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let script = format!("await import({});", serde_json::to_string(path).unwrap());
    let wrapper = root.join("guarded-backend.js");
    fs::write(&wrapper, common::block_backend_network(&script)).unwrap();
    let owner_name = format!("Local\\goldfinch-test-{id}");
    let _owner = try_acquire(&owner_name).unwrap().unwrap();
    let pipe_name = format!(r"\\.\pipe\goldfinch-test-{id}");
    let pipe = ControlPipe::create(&pipe_name).unwrap();
    let arguments = vec!["--no-install".into(), wrapper.into_os_string()];
    let mut child = BackendChild::spawn(&bun(), &arguments, &owner_name, &pipe_name, None).unwrap();
    let reader = ControlReader::start(pipe, child.id());
    let first = match reader.recv_timeout(Duration::from_secs(10)) {
        Ok(ControlEvent::Message(message)) => message,
        Ok(ControlEvent::Failed { error, .. }) => panic!("Control pipe failed: {error}"),
        Ok(ControlEvent::Closed) => panic!("Control pipe closed before startup"),
        Err(error) => {
            child.close_input();
            if matches!(error, mpsc::RecvTimeoutError::Timeout) {
                if child.try_wait().unwrap().is_none() {
                    child.terminate().unwrap();
                }
                interrupt_pending_accept(&pipe_name).unwrap();
            }
            let status = child.wait().unwrap();
            let tail = child.collect_output().unwrap();
            reader.finish().unwrap();
            panic!(
                "No control message: {error}; child {status}; stderr {}",
                String::from_utf8_lossy(&tail)
            );
        }
    };
    let mut handshake = StartupHandshake::default();
    assert_eq!(handshake.accept(first).unwrap(), HandshakeAction::SendStart);
    child
        .send(&ParentControl::Start {
            data_root: root.join("data").to_str().unwrap(),
            run_directory: logs.to_str().unwrap(),
            run_id: "native-test",
            sounds_directory: root.to_str().unwrap(),
            frontend_directory: root.to_str().unwrap(),
            app_version: "0.1.0",
        })
        .unwrap();
    let ControlEvent::Message(level) = reader.recv_timeout(Duration::from_secs(10)).unwrap() else {
        panic!("Missing log level");
    };
    assert_eq!(
        handshake.accept(level).unwrap(),
        HandshakeAction::SetLogLevel(false)
    );
    let ControlEvent::Message(ready) = reader.recv_timeout(Duration::from_secs(10)).unwrap() else {
        panic!("Missing readiness");
    };
    let HandshakeAction::Ready(endpoint) = handshake.accept(ready).unwrap() else {
        panic!("Invalid readiness");
    };
    child.discard_startup_tail().unwrap();
    let address = endpoint.strip_prefix("http://").unwrap();
    let mut request = TcpStream::connect(address).unwrap();
    request
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    request
        .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .unwrap();
    let mut response = String::new();
    request.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 404"), "{response}");
    child.send(&ParentControl::Shutdown).unwrap();
    assert!(wait_for_exit(&mut child).success());
    assert_eq!(child.collect_output().unwrap(), Vec::<u8>::new());
    reader.finish().unwrap();
    assert!(TcpStream::connect(address).is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn retains_missing_script_diagnostic_without_starting_a_pipe() {
    let missing = std::env::temp_dir().join(format!("goldfinch-missing-{}.js", unique()));
    let arguments = vec!["--no-install".into(), missing.into_os_string()];
    let mut child =
        BackendChild::spawn(&bun(), &arguments, "unused-owner", r"\\.\pipe\unused", None).unwrap();
    assert!(!wait_for_exit(&mut child).success());
    let tail = String::from_utf8_lossy(&child.collect_output().unwrap()).into_owned();
    assert!(
        tail.contains("not found") || tail.contains("Cannot find"),
        "{tail}"
    );
}

#[test]
fn compiled_child_uses_authenticated_control_and_shuts_down() {
    const ISOLATED: &str = "GOLDFINCH_COMPILED_CHILD_TEST_ROOT";
    if std::env::var_os(ISOLATED).is_none() {
        let root = isolated::root("goldfinch-compiled-child-isolated");
        let output = Command::new("bun")
            .args(["-p", "process.execPath"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let bun = PathBuf::from(String::from_utf8(output.stdout).unwrap().trim());
        fs::copy(bun, root.join("bun.exe")).unwrap();
        let mut environment = isolated::environment(&root);
        let path = environment
            .iter_mut()
            .find(|(name, _)| *name == "PATH")
            .unwrap();
        path.1 = std::env::join_paths(
            std::iter::once(root.clone()).chain(std::env::split_paths(&path.1)),
        )
        .unwrap();
        let (status, output) = isolated::run_with_env(
            &root,
            &std::env::current_exe().unwrap(),
            ISOLATED,
            "compiled_child_uses_authenticated_control_and_shuts_down",
            Duration::from_secs(30),
            Some(&environment),
        );
        cleanup::cleanup(&root, &output);
        assert!(status.is_some_and(|status| status.success()), "{output}");
        return;
    }
    let id = unique();
    let root = std::env::temp_dir().join(format!("goldfinch-compiled-test-{id}"));
    fs::create_dir(&root).unwrap();
    common::prepare_payload(&root);
    let package = root.join("package");
    let script_path = package.join("app").join("backend").join("main.js");
    let script = fs::read_to_string(&script_path).unwrap();
    fs::write(&script_path, common::block_backend_network(&script)).unwrap();
    common::compile_payload(&package);
    let logs = root.join("logs");
    fs::create_dir(&logs).unwrap();
    let owner_name = format!("Local\\goldfinch-test-{id}");
    let _owner = try_acquire(&owner_name).unwrap().unwrap();
    let pipe_name = format!(r"\\.\pipe\goldfinch-test-{id}");
    let pipe = ControlPipe::create(&pipe_name).unwrap();
    let executable = package.join("backend.exe");
    let mut child = BackendChild::spawn(
        &executable,
        &[],
        &owner_name,
        &pipe_name,
        Some(&package.join("pi")),
    )
    .unwrap();
    let reader = ControlReader::start(pipe, child.id());
    let ControlEvent::Message(first) = reader.recv_timeout(Duration::from_secs(10)).unwrap() else {
        panic!("Missing owner handshake");
    };
    let mut handshake = StartupHandshake::default();
    assert_eq!(handshake.accept(first).unwrap(), HandshakeAction::SendStart);
    child
        .send(&ParentControl::Start {
            data_root: root.join("data").to_str().unwrap(),
            run_directory: logs.to_str().unwrap(),
            run_id: "native-test",
            sounds_directory: root.to_str().unwrap(),
            frontend_directory: root.to_str().unwrap(),
            app_version: "0.1.0",
        })
        .unwrap();
    let ControlEvent::Message(level) = reader.recv_timeout(Duration::from_secs(10)).unwrap() else {
        panic!("Missing log level");
    };
    assert_eq!(
        handshake.accept(level).unwrap(),
        HandshakeAction::SetLogLevel(false)
    );
    let ControlEvent::Message(ready) = reader.recv_timeout(Duration::from_secs(10)).unwrap() else {
        panic!("Missing readiness");
    };
    assert!(matches!(
        handshake.accept(ready).unwrap(),
        HandshakeAction::Ready(_)
    ));
    child.discard_startup_tail().unwrap();
    child.send(&ParentControl::Shutdown).unwrap();
    assert!(wait_for_exit(&mut child).success());
    assert_eq!(child.collect_output().unwrap(), Vec::<u8>::new());
    reader.finish().unwrap();
    fs::remove_dir_all(root).unwrap();
}
