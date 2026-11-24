use std::{
    io,
    os::windows::io::{FromRawHandle, OwnedHandle},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
    System::Threading::CreateMutexW,
};

pub struct SessionOwner {
    _handle: OwnedHandle,
}

pub fn try_acquire(name: &str) -> io::Result<Option<SessionOwner>> {
    if name.contains('\0') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Session ownership name contains a null character",
        ));
    }
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let handle = unsafe { CreateMutexW(ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let already_exists = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    if already_exists {
        Ok(None)
    } else {
        Ok(Some(SessionOwner { _handle: handle }))
    }
}
