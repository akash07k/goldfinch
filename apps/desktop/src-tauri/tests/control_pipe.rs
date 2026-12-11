//! Integration tests for authenticated Windows control pipes.
#![cfg(windows)]

use std::{
    fs::OpenOptions,
    io::{self, Read, Write},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use app_lib::{
    control_frame::read_frame,
    control_pipe::{ControlPipe, interrupt_pending_accept},
};

fn name(test: &str) -> String {
    format!(r"\\.\pipe\goldfinch-test-{}-{test}", std::process::id())
}

#[test]
fn accepts_only_the_expected_process_and_reads_fragmented_frames() {
    let name = name("fragmented");
    let pipe = ControlPipe::create(&name).unwrap();
    let server = thread::spawn(move || pipe.accept(std::process::id()).unwrap());
    let mut client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(name)
        .unwrap();
    for byte in b"\0\0\0\x15{\"type\":\"owner-held\"}" {
        client.write_all(&[*byte]).unwrap();
    }
    let mut reader = server.join().unwrap();
    assert_eq!(
        read_frame(&mut reader).unwrap().unwrap(),
        br#"{"type":"owner-held"}"#
    );
}

#[test]
fn rejects_mismatched_pid_and_duplicate_pipe_instances() {
    let name = name("mismatched");
    let pipe = ControlPipe::create(&name).unwrap();
    assert!(ControlPipe::create(&name).is_err());
    let server = thread::spawn(move || pipe.accept(0));
    let _client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(name)
        .unwrap();
    assert_eq!(
        server.join().unwrap().unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
}

#[test]
fn accepts_a_real_owned_child() {
    const PIPE_NAME: &str = "GOLDFINCH_TEST_CONTROL_PIPE";
    if let Some(name) = std::env::var_os(PIPE_NAME) {
        let mut pipe = OpenOptions::new()
            .read(true)
            .write(true)
            .open(name)
            .unwrap();
        pipe.write_all(b"\0\0\0\x15{\"type\":\"owner-held\"}")
            .unwrap();
        let mut input = Vec::new();
        io::stdin().read_to_end(&mut input).unwrap();
        return;
    }

    let name = name("owned-child");
    let pipe = ControlPipe::create(&name).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "accepts_a_real_owned_child"])
        .env(PIPE_NAME, &name)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let expected_pid = child.id();
    let (sender, receiver) = mpsc::sync_channel(1);
    let server = thread::spawn(move || sender.send(pipe.accept(expected_pid)));
    let accepted = match receiver.recv_timeout(Duration::from_secs(10)) {
        Ok(result) => result.unwrap(),
        Err(error) => {
            let _ = OpenOptions::new().read(true).write(true).open(name);
            drop(child.stdin.take());
            child.wait().unwrap();
            server.join().unwrap().unwrap();
            panic!("Child did not connect: {error}");
        }
    };
    let mut reader = accepted;
    assert_eq!(
        read_frame(&mut reader).unwrap().unwrap(),
        br#"{"type":"owner-held"}"#
    );
    drop(child.stdin.take());
    assert!(child.wait().unwrap().success());
    server.join().unwrap().unwrap();
}

#[test]
fn rejects_invalid_names() {
    assert!(ControlPipe::create("invalid").is_err());
    assert!(ControlPipe::create("\\\\.\\pipe\\bad\0name").is_err());
}

#[test]
fn interrupts_an_accept_when_the_child_does_not_connect() {
    let name = name("interrupted");
    let pipe = ControlPipe::create(&name).unwrap();
    let server = thread::spawn(move || pipe.accept(0));
    interrupt_pending_accept(&name).unwrap();
    assert!(server.join().unwrap().is_err());
    interrupt_pending_accept(&name).unwrap();
}
