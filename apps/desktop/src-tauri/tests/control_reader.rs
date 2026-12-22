//! Integration tests for reading backend control messages.
#![cfg(windows)]

use std::{
    fs::OpenOptions,
    io::{self, Write},
};

use app_lib::{
    control_message::BackendControl,
    control_pipe::{ControlPipe, interrupt_pending_accept},
    control_reader::{ControlEvent, ControlReader},
};
use deadlines::POSITIVE_WAIT;

#[path = "common/deadlines.rs"]
mod deadlines;

fn name(test: &str) -> String {
    format!(
        r"\\.\pipe\goldfinch-reader-test-{}-{test}",
        std::process::id()
    )
}

#[test]
fn delivers_messages_and_observes_clean_disconnect() {
    let name = name("messages");
    let reader = ControlReader::start(ControlPipe::create(&name).unwrap(), std::process::id());
    let mut client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(name)
        .unwrap();
    client
        .write_all(b"\0\0\0\x15{\"type\":\"owner-held\"}")
        .unwrap();
    match reader.recv_timeout(POSITIVE_WAIT).unwrap() {
        ControlEvent::Message(message) => assert_eq!(message, BackendControl::OwnerHeld {}),
        _ => panic!("Expected an owner-held message"),
    }
    drop(client);
    assert!(matches!(
        reader.recv_timeout(POSITIVE_WAIT).unwrap(),
        ControlEvent::Closed
    ));
    reader.finish().unwrap();
}

#[test]
fn reports_a_truncated_frame() {
    let name = name("truncated");
    let reader = ControlReader::start(ControlPipe::create(&name).unwrap(), std::process::id());
    let mut client = OpenOptions::new()
        .read(true)
        .write(true)
        .open(name)
        .unwrap();
    client
        .write_all(b"\0\0\0\x15{\"type\":\"owner-held\"}")
        .unwrap();
    assert!(matches!(
        reader.recv_timeout(POSITIVE_WAIT).unwrap(),
        ControlEvent::Message(BackendControl::OwnerHeld {})
    ));
    client.write_all(b"\0\0\0\x15{\"type").unwrap();
    drop(client);
    match reader.recv_timeout(POSITIVE_WAIT).unwrap() {
        ControlEvent::Failed { error, connected } => {
            assert!(connected);
            assert_eq!(error.kind(), io::ErrorKind::UnexpectedEof);
        }
        _ => panic!("Expected a truncated frame error"),
    }
    reader.finish().unwrap();
}

#[test]
fn pending_accept_can_be_interrupted_after_child_exit() {
    let name = name("interrupted");
    let reader = ControlReader::start(ControlPipe::create(&name).unwrap(), 0);
    interrupt_pending_accept(&name).unwrap();
    assert!(matches!(
        reader.recv_timeout(POSITIVE_WAIT).unwrap(),
        ControlEvent::Failed {
            connected: false,
            ..
        }
    ));
    reader.finish().unwrap();
}
