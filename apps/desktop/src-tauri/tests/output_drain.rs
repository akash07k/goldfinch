//! Tests for draining backend child output.
use std::{
    io::{self, Read, Write},
    process::{Child, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

use app_lib::output_drain::OutputDrains;
use deadlines::POSITIVE_WAIT;

#[path = "common/deadlines.rs"]
mod deadlines;

fn wait_for_exit(child: &mut Child) -> ExitStatus {
    let deadline = Instant::now() + POSITIVE_WAIT;
    loop {
        if let Some(status) = child.try_wait().expect("inspect child status") {
            return status;
        }
        if Instant::now() >= deadline {
            child.kill().expect("kill timed-out output fixture");
            child.wait().expect("reap timed-out output fixture");
            panic!("Output drain fixture did not exit");
        }
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn drains_both_child_streams_and_keeps_only_the_startup_tail() {
    const CHILD: &str = "GOLDFINCH_TEST_OUTPUT_CHILD";
    if std::env::var_os(CHILD).is_some() {
        let output = vec![b'x'; 1024 * 1024];
        io::stdout().write_all(&output).unwrap();
        io::stderr().write_all(&output).unwrap();
        io::stderr().write_all(b"end-of-startup").unwrap();
        let mut input = Vec::new();
        io::stdin().read_to_end(&mut input).unwrap();
        assert_eq!(input, b"still responsive");
        return;
    }

    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "drains_both_child_streams_and_keeps_only_the_startup_tail",
        ])
        .env(CHILD, "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let drains = OutputDrains::start(child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let mut input = child.stdin.take().unwrap();
    input.write_all(b"still responsive").unwrap();
    drop(input);
    assert!(wait_for_exit(&mut child).success());
    let tail = drains.finish().unwrap();
    assert_eq!(tail.len(), 16 * 1024);
    assert!(tail.ends_with(b"end-of-startup"));
}

#[test]
fn discards_startup_capture_after_readiness() {
    let drains = OutputDrains::start(io::empty(), io::repeat(b'x').take(32 * 1024));
    drains.discard_startup_tail().unwrap();
    assert_eq!(drains.finish().unwrap(), Vec::<u8>::new());
}

#[test]
fn reports_drain_errors() {
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::other("broken stream"))
        }
    }
    let drains = OutputDrains::start(Broken, io::empty());
    assert!(drains.finish().is_err());
}
