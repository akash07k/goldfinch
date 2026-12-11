use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE,
    },
    Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX},
    System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
    },
};

/// An owned server endpoint for the backend control channel.
#[derive(Debug)]
pub struct ControlPipe {
    handle: OwnedHandle,
}

/// Connects to the pipe to unblock a pending accept.
///
/// # Errors
///
/// Returns an error if the connection fails for a reason other than a missing or busy pipe.
pub fn interrupt_pending_accept(name: &str) -> io::Result<()> {
    match OpenOptions::new().read(true).write(true).open(name) {
        Ok(_) => Ok(()),
        Err(error)
            if matches!(
                error
                    .raw_os_error()
                    .and_then(|code| u32::try_from(code).ok()),
                Some(ERROR_PIPE_BUSY | ERROR_FILE_NOT_FOUND)
            ) =>
        {
            Ok(())
        }
        Err(error) => Err(error),
    }
}

impl ControlPipe {
    /// Creates the first local instance of the named control pipe.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid name or a Windows pipe creation failure.
    pub fn create(name: &str) -> io::Result<Self> {
        if !name.starts_with(r"\\.\pipe\") || name.contains('\0') {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid control pipe name",
            ));
        }
        let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
        // SAFETY: The pipe name is NUL-terminated and remains alive for the call;
        // the null security attributes request the Windows defaults.
        let handle = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                4096,
                4096,
                0,
                ptr::null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            // SAFETY: A successful CreateNamedPipeW returns a new owned handle.
            handle: unsafe { OwnedHandle::from_raw_handle(handle) },
        })
    }

    /// Blocks until a client connects; callers must arrange timeout cancellation off the UI thread.
    ///
    /// # Errors
    ///
    /// Returns an error if connection or client identification fails, or the client is not
    /// the expected backend process.
    pub fn accept(self, expected_pid: u32) -> io::Result<File> {
        let handle = self.handle.as_raw_handle();
        // SAFETY: The owned pipe handle is live and a null OVERLAPPED requests a synchronous call.
        let connected = unsafe { ConnectNamedPipe(handle, ptr::null_mut()) };
        if connected == 0 {
            let error = io::Error::last_os_error();
            if error
                .raw_os_error()
                .and_then(|code| u32::try_from(code).ok())
                != Some(ERROR_PIPE_CONNECTED)
            {
                return Err(error);
            }
        }
        let mut client_pid = 0;
        // SAFETY: The connected pipe handle is live and client_pid is writable storage.
        if unsafe { GetNamedPipeClientProcessId(handle, &raw mut client_pid) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if client_pid != expected_pid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Control pipe client is not the owned backend",
            ));
        }
        Ok(File::from(self.handle))
    }
}
