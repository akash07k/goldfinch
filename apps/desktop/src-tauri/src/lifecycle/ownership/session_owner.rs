use std::{
    io,
    os::windows::io::{FromRawHandle, OwnedHandle},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
    System::Threading::CreateMutexW,
};

/// Keeps the named session ownership marker alive until dropped.
#[derive(Debug)]
pub struct SessionOwner {
    _handle: OwnedHandle,
}

/// Creates the named ownership marker, or returns `None` if it already exists.
///
/// # Errors
///
/// Returns an error if `name` contains a null character or Windows cannot
/// create or open the named mutex.
pub fn try_acquire(name: &str) -> io::Result<Option<SessionOwner>> {
    if name.contains('\0') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Session ownership name contains a null character",
        ));
    }
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    // SAFETY: The null security attributes are allowed and name is NUL-terminated
    // and remains valid for the duration of the call.
    let handle = unsafe { CreateMutexW(ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: GetLastError has no preconditions; no intervening call changes it.
    let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    // SAFETY: A successful CreateMutexW returns an owned handle that CloseHandle
    // can release, and ownership is transferred exactly once.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    if already_exists {
        Ok(None)
    } else {
        Ok(Some(SessionOwner { _handle: handle }))
    }
}
