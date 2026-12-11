use std::{
    ffi::OsString,
    io::{self, Write},
    path::Path,
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
};

use crate::{
    control_frame::write_frame, control_message::ParentControl, output_drain::OutputDrains,
};

/// Backend process with its control input and output-draining workers.
#[derive(Debug)]
pub struct BackendChild {
    child: Child,
    input: Option<ChildStdin>,
    output: Option<OutputDrains>,
}

impl BackendChild {
    /// Starts a backend process with piped control input and drained output.
    ///
    /// # Errors
    ///
    /// Returns an error if the executable path is not absolute or the process
    /// cannot be started.
    ///
    /// # Panics
    ///
    /// Panics if the spawned process does not provide the requested standard I/O pipes.
    pub fn spawn(
        executable: &Path,
        arguments: &[OsString],
        owner: &str,
        pipe: &str,
        pi_resources: Option<&Path>,
    ) -> io::Result<Self> {
        if !executable.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Backend executable path must be absolute",
            ));
        }
        let mut command = Command::new(executable);
        command
            .args(arguments)
            .arg(owner)
            .arg(pipe)
            .env_remove("BUN_BE_BUN")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(pi_resources) = pi_resources {
            command.env("GOLDFINCH_PI_RESOURCES", pi_resources);
            if std::env::var_os("PI_PACKAGE_DIR").is_none_or(|value| value.is_empty()) {
                command.env("PI_PACKAGE_DIR", pi_resources);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn()?;
        let input = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        Ok(Self {
            child,
            input: Some(input),
            output: Some(OutputDrains::start(stdout, stderr)),
        })
    }

    /// Returns the backend process identifier.
    pub fn id(&self) -> u32 {
        self.child.id()
    }

    /// Sends and flushes a control message to the backend.
    ///
    /// # Errors
    ///
    /// Returns an error if the input is closed, serialization fails, or writing fails.
    pub fn send(&mut self, message: &ParentControl<'_>) -> io::Result<()> {
        let input = self.input.as_mut().ok_or_else(|| {
            io::Error::new(io::ErrorKind::BrokenPipe, "Backend control input is closed")
        })?;
        let payload = serde_json::to_vec(message).map_err(io::Error::other)?;
        write_frame(input, &payload)?;
        input.flush()
    }

    /// Closes the backend control input.
    pub fn close_input(&mut self) {
        self.input.take();
    }

    /// Stops capturing and clears the startup stderr tail.
    ///
    /// # Errors
    ///
    /// Returns an error if output was already collected or capture state is unavailable.
    pub fn discard_startup_tail(&self) -> io::Result<()> {
        self.output
            .as_ref()
            .ok_or_else(|| io::Error::other("Backend output is already collected"))?
            .discard_startup_tail()
    }

    /// Polls for the backend's exit status without blocking.
    ///
    /// # Errors
    ///
    /// Returns an error if the process status cannot be queried.
    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    /// Waits for the backend to exit.
    ///
    /// # Errors
    ///
    /// Returns an error if waiting for the process fails.
    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        self.child.wait()
    }

    /// Requests termination of the backend process.
    ///
    /// # Errors
    ///
    /// Returns an error if the process cannot be terminated.
    pub fn terminate(&mut self) -> io::Result<()> {
        self.child.kill()
    }

    /// Joins the output drains after process exit and returns the startup stderr tail.
    ///
    /// # Errors
    ///
    /// Returns an error if the process is still running, output was already
    /// collected, or checking the process or joining a drain fails.
    pub fn collect_output(&mut self) -> io::Result<Vec<u8>> {
        if self.child.try_wait()?.is_none() {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "Backend process has not exited",
            ));
        }
        self.output
            .take()
            .ok_or_else(|| io::Error::other("Backend output is already collected"))?
            .finish()
    }
}
