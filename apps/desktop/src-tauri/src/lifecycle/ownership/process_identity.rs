use std::{
    ffi::OsString,
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};

use windows_sys::Win32::{
    Foundation::{ERROR_GEN_FAILURE, ERROR_INVALID_PARAMETER},
    Globalization::{CSTR_EQUAL, CompareStringOrdinal},
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
};

pub(crate) fn process_disappeared(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(code) if code == ERROR_GEN_FAILURE.cast_signed()
            || code == ERROR_INVALID_PARAMETER.cast_signed()
    )
}

pub(crate) fn same_path(left: &Path, right: &Path) -> io::Result<bool> {
    let left: Vec<u16> = left.as_os_str().encode_wide().collect();
    let right: Vec<u16> = right.as_os_str().encode_wide().collect();
    let left_len = i32::try_from(left.len())
        .map_err(|_| io::Error::other("Process path is too long to compare"))?;
    let right_len = i32::try_from(right.len())
        .map_err(|_| io::Error::other("Package path is too long to compare"))?;
    // SAFETY: Both pointers remain valid for their checked lengths during the call.
    let result =
        unsafe { CompareStringOrdinal(left.as_ptr(), left_len, right.as_ptr(), right_len, 1) };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(result == CSTR_EQUAL)
    }
}

pub(crate) fn process_path(pid: u32) -> io::Result<PathBuf> {
    // SAFETY: The process ID and access flags are passed by value.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: A successful OpenProcess returns a new owned handle.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    process_path_for_handle(&handle)
}

pub(crate) fn process_path_for_handle(handle: &OwnedHandle) -> io::Result<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut len = u32::try_from(buffer.len())
        .map_err(|_| io::Error::other("Process path buffer is too large"))?;
    // SAFETY: The owned process handle is live and the buffer has len writable UTF-16 units.
    if unsafe {
        QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buffer.as_mut_ptr(), &raw mut len)
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let len = usize::try_from(len).map_err(|_| io::Error::other("Process path is too long"))?;
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_transient_process_disappearance_errors() {
        assert!(process_disappeared(&io::Error::from_raw_os_error(
            ERROR_GEN_FAILURE.cast_signed()
        )));
        assert!(process_disappeared(&io::Error::from_raw_os_error(
            ERROR_INVALID_PARAMETER.cast_signed()
        )));
        assert!(!process_disappeared(&io::Error::from_raw_os_error(5)));
    }
}
