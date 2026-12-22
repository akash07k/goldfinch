#![allow(
    dead_code,
    reason = "Each integration test uses a subset of the shared helpers"
)]

use crate::deadlines::POSITIVE_WAIT;
use std::{
    ffi::OsString,
    fmt::Write as _,
    fs, io,
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
        QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
    },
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
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let path = parent.join(format!(
        "{label}-{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos(),
        NEXT.fetch_add(1, Ordering::Relaxed)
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

struct ProcessJob(HANDLE);

impl ProcessJob {
    fn new() -> io::Result<Self> {
        // SAFETY: Security attributes and name are optional for a private anonymous job.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
            BasicLimitInformation:
                windows_sys::Win32::System::JobObjects::JOBOBJECT_BASIC_LIMIT_INFORMATION {
                    LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                    ..Default::default()
                },
            ..Default::default()
        };
        let length = u32::try_from(std::mem::size_of_val(&limits))
            .expect("job object limit information fits in u32");
        // SAFETY: limits is writable for the duration of the call and length matches its layout.
        if unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                length,
            )
        } == 0
        {
            let error = io::Error::last_os_error();
            // SAFETY: handle is a live job handle created above.
            unsafe { CloseHandle(handle) };
            return Err(error);
        }
        Ok(Self(handle))
    }

    fn assign(&self, child: &std::process::Child) -> io::Result<()> {
        // SAFETY: The process handle is live for the supplied child and the job handle is owned.
        if unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle()) } == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    fn active_processes(&self) -> io::Result<u32> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        let length = u32::try_from(std::mem::size_of_val(&accounting))
            .expect("job accounting information fits in u32");
        // SAFETY: accounting is writable, and length matches the complete output structure.
        if unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicAccountingInformation,
                (&raw mut accounting).cast(),
                length,
                std::ptr::null_mut(),
            )
        } == 0
        {
            Err(io::Error::last_os_error())
        } else {
            Ok(accounting.ActiveProcesses)
        }
    }

    fn terminate_and_wait(&self) -> io::Result<()> {
        if self.active_processes()? == 0 {
            return Ok(());
        }
        // SAFETY: The job handle is live, and exit code 1 is copied into each terminated process.
        if unsafe { TerminateJobObject(self.0, 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let deadline = Instant::now() + POSITIVE_WAIT;
        while self.active_processes()? != 0 {
            if Instant::now() >= deadline {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Fixture process tree did not stop",
                ));
            }
            thread::sleep(Duration::from_millis(25));
        }
        Ok(())
    }
}

impl Drop for ProcessJob {
    fn drop(&mut self) {
        // SAFETY: This is the single owned job handle and is not closed elsewhere.
        unsafe { CloseHandle(self.0) };
    }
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
    let job = ProcessJob::new().expect("create isolated fixture process job");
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
    job.assign(&child)
        .expect("assign isolated test process to its job");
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
    job.terminate_and_wait()
        .expect("stop isolated fixture process tree");
    let mut output = fs::read_to_string(output_path).expect("read isolated child output");
    if status.is_none() {
        writeln!(
            output,
            "\nIsolated test `{test}` exceeded its {timeout:?} limit and was killed"
        )
        .expect("writing to a string cannot fail");
    }
    // A name that matches no test still exits successfully. The child may end
    // the process itself, so only the harness header is sure to be printed.
    assert!(
        !status.is_some_and(|status| status.success()) || output.contains("running 1 test"),
        "Isolated test `{test}` did not run:\n{output}"
    );
    (status, output)
}
