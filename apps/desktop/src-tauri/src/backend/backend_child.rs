use std::{
    ffi::OsString,
    io::{self, Write},
    path::Path,
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
};

use crate::{
    control_frame::write_frame, control_message::ParentControl, output_drain::OutputDrains,
};

pub struct BackendChild {
    child: Child,
    input: Option<ChildStdin>,
    output: Option<OutputDrains>,
}

impl BackendChild {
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

    pub fn id(&self) -> u32 {
        self.child.id()
    }

    pub fn send(&mut self, message: &ParentControl<'_>) -> io::Result<()> {
        let input = self.input.as_mut().ok_or_else(|| {
            io::Error::new(io::ErrorKind::BrokenPipe, "Backend control input is closed")
        })?;
        let payload = serde_json::to_vec(message).map_err(io::Error::other)?;
        write_frame(input, &payload)?;
        input.flush()
    }

    pub fn close_input(&mut self) {
        self.input.take();
    }

    pub fn discard_startup_tail(&self) -> io::Result<()> {
        self.output
            .as_ref()
            .ok_or_else(|| io::Error::other("Backend output is already collected"))?
            .discard_startup_tail()
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        self.child.wait()
    }

    pub fn terminate(&mut self) -> io::Result<()> {
        self.child.kill()
    }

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
