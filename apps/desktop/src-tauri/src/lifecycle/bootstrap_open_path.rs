use std::{os::windows::ffi::OsStrExt, path::Path, ptr};

use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

pub(crate) fn open_path(path: Option<String>, label: &str) -> Result<(), String> {
    let path = path.ok_or_else(|| format!("{label} path is not available yet."))?;
    let wide: Vec<u16> = Path::new(&path)
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    // SAFETY: The path is NUL-terminated and remains alive for the shell call.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            ptr::null(),
            wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    }
    .expose_provenance()
    .cast_signed();
    if result <= 32 {
        return Err(format!(
            "Cannot open {label}: {path} (Windows error {result})."
        ));
    }
    Ok(())
}
