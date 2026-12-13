use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc::{self, Receiver, Sender},
    },
};

use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError, WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{
        CreateEventW, EVENT_MODIFY_STATE, INFINITE, OpenEventW, OpenProcess,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, SetEvent, WaitForMultipleObjects,
        WaitForSingleObject,
    },
};

static NEXT_REQUEST: AtomicU32 = AtomicU32::new(1);

fn name(pid: u32, request: u32, outcome: &str) -> Vec<u16> {
    format!("Local\\Goldfinch.Desktop.Switch.{pid}.{request}.{outcome}")
        .encode_utf16()
        .chain([0])
        .collect()
}

fn create_event(pid: u32, request: u32, outcome: &str) -> io::Result<OwnedHandle> {
    let name = name(pid, request, outcome);
    // SAFETY: The event name is NUL-terminated and the security attributes are optional.
    let handle = unsafe { CreateEventW(ptr::null(), 1, 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: GetLastError is read before another Win32 call.
    let exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    // SAFETY: A successful CreateEventW returns an owned handle.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    if exists {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Switch event already exists",
        ));
    }
    Ok(handle)
}

fn open_event(pid: u32, request: u32, outcome: &str) -> io::Result<OwnedHandle> {
    let name = name(pid, request, outcome);
    // SAFETY: The event name is NUL-terminated and remains live for the call.
    let handle = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: A successful OpenEventW returns an owned handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

pub(crate) struct SwitchWaiter {
    request: u32,
    ready: OwnedHandle,
    canceled: OwnedHandle,
}

impl SwitchWaiter {
    pub(crate) fn new() -> io::Result<Self> {
        let pid = std::process::id();
        let request = NEXT_REQUEST.fetch_add(1, Ordering::Relaxed);
        Ok(Self {
            request,
            ready: create_event(pid, request, "Ready")?,
            canceled: create_event(pid, request, "Canceled")?,
        })
    }

    pub(crate) fn request_id(&self) -> u32 {
        self.request
    }

    pub(crate) fn wait(&self, process: &OwnedHandle) -> io::Result<bool> {
        let handles = [self.canceled.as_raw_handle(), process.as_raw_handle()];
        // SAFETY: Both handles remain live throughout the wait.
        let result = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
        if result == WAIT_OBJECT_0 {
            return Ok(false);
        }
        if result != WAIT_OBJECT_0 + 1 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: The ready event is live and the zero timeout does not block.
        match unsafe { WaitForSingleObject(self.ready.as_raw_handle(), 0) } {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            _ => Err(io::Error::last_os_error()),
        }
    }
}

pub(crate) fn owner_process(pid: u32) -> io::Result<OwnedHandle> {
    // SAFETY: The access flags and process ID are passed by value.
    let process = unsafe {
        OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            pid,
        )
    };
    if process.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: A successful OpenProcess returns an owned handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(process) })
}

pub(crate) struct SwitchRequest {
    ready: OwnedHandle,
    canceled: OwnedHandle,
    completed: bool,
    quit_finished: Option<Receiver<()>>,
}

impl SwitchRequest {
    pub(crate) fn open(pid: u32, request: u32) -> io::Result<Self> {
        Ok(Self {
            ready: open_event(pid, request, "Ready")?,
            canceled: open_event(pid, request, "Canceled")?,
            completed: false,
            quit_finished: None,
        })
    }

    pub(crate) fn wait_for_quit(&mut self) -> Sender<()> {
        let (sender, receiver) = mpsc::channel();
        self.quit_finished = Some(receiver);
        sender
    }

    pub(crate) fn ready(mut self) -> io::Result<()> {
        if let Some(quit_finished) = self.quit_finished.take() {
            quit_finished
                .recv()
                .map_err(|_| io::Error::other("The Quit workflow did not finish."))?;
        }
        // SAFETY: The event handle is live and permits signaling.
        if unsafe { SetEvent(self.ready.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        self.completed = true;
        Ok(())
    }
}

impl Drop for SwitchRequest {
    fn drop(&mut self) {
        if !self.completed {
            // SAFETY: The event handle is live and permits signaling.
            if unsafe { SetEvent(self.canceled.as_raw_handle()) } == 0 {
                log::error!(
                    "Cannot cancel desktop switch: {}",
                    io::Error::last_os_error()
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io::Write,
        process::{Command, Stdio},
        sync::mpsc,
        thread,
        time::Duration,
    };

    use super::*;

    #[test]
    fn cancellation_unblocks_the_waiter_without_starting() {
        let waiter = SwitchWaiter::new().unwrap();
        let request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let process = owner_process(std::process::id()).unwrap();
        let worker = thread::spawn(move || waiter.wait(&process));
        drop(request);
        assert!(!worker.join().unwrap().unwrap());
    }

    #[test]
    fn shutdown_waits_for_the_quit_workflow_to_finish() {
        let waiter = SwitchWaiter::new().unwrap();
        let mut request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let finished = request.wait_for_quit();
        let (send, receive) = mpsc::channel();
        let worker = thread::spawn(move || send.send(request.ready()).unwrap());
        assert!(receive.recv_timeout(Duration::from_millis(100)).is_err());
        finished.send(()).unwrap();
        receive
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn interrupted_quit_cancels_the_switch() {
        let waiter = SwitchWaiter::new().unwrap();
        let mut request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let finished = request.wait_for_quit();
        let process = owner_process(std::process::id()).unwrap();
        drop(finished);
        assert!(request.ready().is_err());
        assert!(!waiter.wait(&process).unwrap());
    }

    #[test]
    fn switch_waits_for_confirmed_process_exit() {
        const CHILD: &str = "GOLDFINCH_SWITCH_WAIT_CHILD";
        if std::env::var_os(CHILD).is_some() {
            let mut input = [0];
            std::io::Read::read_exact(&mut std::io::stdin(), &mut input).unwrap();
            return;
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "desktop_switch::tests::switch_waits_for_confirmed_process_exit",
            ])
            .env(CHILD, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let waiter = SwitchWaiter::new().unwrap();
        let request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let process = owner_process(child.id()).unwrap();
        let (send, receive) = mpsc::channel();
        let worker = thread::spawn(move || send.send(waiter.wait(&process)).unwrap());
        request.ready().unwrap();
        assert!(receive.recv_timeout(Duration::from_millis(100)).is_err());
        child.stdin.take().unwrap().write_all(&[1]).unwrap();
        assert!(child.wait().unwrap().success());
        assert!(
            receive
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap()
        );
        worker.join().unwrap();
    }

    #[test]
    fn owner_exit_without_readiness_does_not_start_the_switch() {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "desktop_switch::tests::switch_waits_for_confirmed_process_exit",
            ])
            .env("GOLDFINCH_SWITCH_WAIT_CHILD", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let waiter = SwitchWaiter::new().unwrap();
        let _request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let process = owner_process(child.id()).unwrap();
        child.stdin.take().unwrap().write_all(&[1]).unwrap();
        assert!(child.wait().unwrap().success());
        assert!(!waiter.wait(&process).unwrap());
    }

    #[test]
    fn another_process_can_confirm_the_switch() {
        const CHILD: &str = "GOLDFINCH_SWITCH_CONFIRM_CHILD";
        if let Some(value) = std::env::var_os(CHILD) {
            let value = value.into_string().unwrap();
            let (pid, request) = value.split_once(':').unwrap();
            SwitchRequest::open(pid.parse().unwrap(), request.parse().unwrap())
                .unwrap()
                .ready()
                .unwrap();
            let mut input = [0];
            std::io::Read::read_exact(&mut std::io::stdin(), &mut input).unwrap();
            return;
        }
        let waiter = SwitchWaiter::new().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "desktop_switch::tests::another_process_can_confirm_the_switch",
            ])
            .env(
                CHILD,
                format!("{}:{}", std::process::id(), waiter.request_id()),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let process = owner_process(child.id()).unwrap();
        child.stdin.take().unwrap().write_all(&[1]).unwrap();
        assert!(waiter.wait(&process).unwrap());
        assert!(child.wait().unwrap().success());
    }
}
