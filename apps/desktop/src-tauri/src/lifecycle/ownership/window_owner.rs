use std::{
    io, ptr,
    rc::Rc,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, SetLastError, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            EnumWindows, GetForegroundWindow, GetPropW, GetWindowThreadProcessId, IsIconic,
            IsWindow, IsWindowVisible, PostMessageW, RegisterWindowMessageW, RemovePropW,
            SMTO_ABORTIFHUNG, SendMessageTimeoutW, SetForegroundWindow, SetPropW, WM_NCDESTROY,
        },
    },
};

/// Returns whether the window is visible, not minimized, and in the foreground.
pub fn is_foreground(window: isize) -> bool {
    let hwnd = ptr::with_exposed_provenance_mut(window.cast_unsigned());
    // SAFETY: These Win32 queries accept opaque window handles, including invalid handles.
    if unsafe { GetForegroundWindow() } != hwnd {
        return false;
    }
    // SAFETY: The handle is passed to Win32 without dereferencing it.
    if unsafe { IsWindowVisible(hwnd) } == 0 {
        return false;
    }
    // SAFETY: The handle is passed to Win32 without dereferencing it.
    unsafe { IsIconic(hwnd) == 0 }
}

struct MarkedWindow {
    marker: Vec<u16>,
    show_message: u32,
    quit_message: u32,
    switch_message: u32,
    // Subclass callbacks run on the window thread; reentrant destruction must not drop this early.
    show: Rc<dyn Fn() + Send>,
    quit: Arc<dyn Fn() + Send + Sync>,
    switch: Arc<dyn Fn(u32, u32) -> bool + Send + Sync>,
}

fn name(value: &str) -> io::Result<Vec<u16>> {
    if value.is_empty() || value.contains('\0') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid owner window marker",
        ));
    }
    Ok(value.encode_utf16().chain([0]).collect())
}

/// Marks a window owned by this process so other instances can find it.
///
/// # Errors
///
/// Returns an error for an invalid marker or window, a foreign window, or a Win32 failure.
pub fn mark(window: isize, marker: &str) -> io::Result<()> {
    let marker = name(marker)?;
    let window = ptr::with_exposed_provenance_mut(window.cast_unsigned());
    let mut pid = 0;
    // SAFETY: The handle is opaque and pid points to writable storage.
    if unsafe { GetWindowThreadProcessId(window, &raw mut pid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if pid != std::process::id() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Window belongs to another process",
        ));
    }
    let pid = usize::try_from(pid).map_err(|_| io::Error::other("Invalid process ID"))?;
    // SAFETY: The marker is NUL-terminated; the property value is an opaque numeric PID.
    if unsafe { SetPropW(window, marker.as_ptr(), ptr::without_provenance_mut(pid)) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Removes a previously installed owner marker.
///
/// # Errors
///
/// Returns an error if the marker is invalid or cannot be removed.
pub fn unmark(window: isize, marker: &str) -> io::Result<()> {
    let marker = name(marker)?;
    // SAFETY: The handle is opaque and the marker is NUL-terminated.
    if unsafe {
        RemovePropW(
            ptr::with_exposed_provenance_mut(window.cast_unsigned()),
            marker.as_ptr(),
        )
    }
    .is_null()
    {
        return Err(io::Error::other("Cannot remove the owner window marker"));
    }
    Ok(())
}

fn registered_message(message: &str) -> io::Result<u32> {
    let message = name(message)?;
    // SAFETY: The message is NUL-terminated and lives through the call.
    let id = unsafe { RegisterWindowMessageW(message.as_ptr()) };
    if id == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(id)
    }
}

/// Marks a window and handles show and quit requests until it is destroyed.
///
/// # Errors
///
/// Returns an error if registration, marking, or subclass installation fails.
pub fn mark_until_destroyed(
    window: isize,
    marker: &str,
    show: impl Fn() + Send + 'static,
    quit: impl Fn() + Send + Sync + 'static,
    switch: impl Fn(u32, u32) -> bool + Send + Sync + 'static,
) -> io::Result<()> {
    let data = Box::new(MarkedWindow {
        marker: name(marker)?,
        show_message: registered_message("Goldfinch.Desktop.ShowWindow")?,
        quit_message: registered_message("Goldfinch.Desktop.Quit")?,
        switch_message: registered_message("Goldfinch.Desktop.Switch")?,
        show: Rc::new(show),
        quit: Arc::new(quit),
        switch: Arc::new(switch),
    });
    mark(window, marker)?;
    let data = Box::into_raw(data).expose_provenance();
    // SAFETY: The window is opaque and data stays allocated until subclass cleanup.
    if unsafe {
        SetWindowSubclass(
            ptr::with_exposed_provenance_mut(window.cast_unsigned()),
            Some(remove_on_destroy),
            data,
            data,
        )
    } == 0
    {
        // SAFETY: Installation failed, so no callback owns the allocation.
        unsafe {
            drop(Box::from_raw(ptr::with_exposed_provenance_mut::<
                MarkedWindow,
            >(data)));
        };
        unmark(window, marker)?;
        return Err(io::Error::other("Cannot register owner window cleanup"));
    }
    Ok(())
}

unsafe extern "system" fn remove_on_destroy(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    // SAFETY: The subclass registration owns this allocation until it is removed.
    let marked = unsafe { &*ptr::with_exposed_provenance::<MarkedWindow>(data) };
    if message == marked.show_message {
        // Showing can reenter the window procedure and destroy the window.
        let show = Rc::clone(&marked.show);
        show();
        return 0;
    }
    if message == marked.quit_message {
        // Quit may destroy the window while its callback is running.
        let quit = Arc::clone(&marked.quit);
        quit();
        return 0;
    }
    if message == marked.switch_message {
        let (Ok(pid), Ok(request)) = (u32::try_from(wparam), u32::try_from(lparam)) else {
            return 0;
        };
        let switch = Arc::clone(&marked.switch);
        return isize::from(switch(pid, request));
    }
    if message == WM_NCDESTROY {
        // SAFETY: The marker remains allocated and NUL-terminated during this call.
        if unsafe { RemovePropW(window, marked.marker.as_ptr()) }.is_null() {
            log::error!("Cannot remove the owner window marker");
        }
        // SAFETY: This callback and ID identify the installed subclass.
        if unsafe { RemoveWindowSubclass(window, Some(remove_on_destroy), id) } != 0 {
            // SAFETY: Successful removal transfers the registered allocation back to us once.
            unsafe {
                drop(Box::from_raw(ptr::with_exposed_provenance_mut::<
                    MarkedWindow,
                >(data)));
            }
        } else {
            log::error!("Cannot remove the owner window cleanup callback");
        }
    }
    // SAFETY: Forward the unchanged arguments supplied by the subclass dispatcher.
    unsafe { DefSubclassProc(window, message, wparam, lparam) }
}

/// Finds a top-level window whose marker agrees with its owning process ID.
///
/// # Errors
///
/// Returns an error for an invalid marker or a failed window enumeration.
pub fn find(marker: &str) -> io::Result<Option<isize>> {
    struct Search {
        marker: Vec<u16>,
        window: HWND,
    }
    unsafe extern "system" fn visit(window: HWND, parameter: LPARAM) -> i32 {
        // SAFETY: EnumWindows passes the live, exclusively borrowed Search pointer unchanged.
        let search =
            unsafe { &mut *ptr::with_exposed_provenance_mut::<Search>(parameter.cast_unsigned()) };
        // SAFETY: The window is supplied by Win32 and the marker is NUL-terminated.
        let property = unsafe { GetPropW(window, search.marker.as_ptr()) }.addr();
        if property != 0 {
            let mut pid = 0;
            // SAFETY: The window is supplied by Win32 and pid is writable.
            unsafe { GetWindowThreadProcessId(window, &raw mut pid) };
            if usize::try_from(pid) == Ok(property) {
                search.window = window;
                return 0;
            }
        }
        1
    }
    let mut search = Search {
        marker: name(marker)?,
        window: ptr::null_mut(),
    };
    // SAFETY: SetLastError updates only this thread's Win32 error state.
    unsafe { SetLastError(0) };
    // SAFETY: EnumWindows invokes visit synchronously while search remains live.
    let result = unsafe {
        EnumWindows(
            Some(visit),
            ptr::from_mut(&mut search).expose_provenance().cast_signed(),
        )
    };
    if !search.window.is_null() {
        return Ok(Some(search.window.expose_provenance().cast_signed()));
    }
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(None)
}

/// Posts a show request to the owner window.
///
/// # Errors
///
/// Returns an error if message registration or posting fails.
pub fn request_show(window: isize) -> io::Result<()> {
    // SAFETY: The handle is opaque and the registered message carries no pointers.
    if unsafe {
        PostMessageW(
            ptr::with_exposed_provenance_mut(window.cast_unsigned()),
            registered_message("Goldfinch.Desktop.ShowWindow")?,
            0,
            0,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Returns the process owning a native window.
///
/// # Errors
///
/// Returns an error when the window is invalid.
pub fn process_id(window: isize) -> io::Result<u32> {
    let mut pid = 0;
    // SAFETY: The handle is opaque and pid points to writable storage.
    if unsafe {
        GetWindowThreadProcessId(
            ptr::with_exposed_provenance_mut(window.cast_unsigned()),
            &raw mut pid,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(pid)
}

/// Requests a switch from the owner window.
///
/// # Errors
///
/// Returns an error if the request cannot be delivered or accepted.
pub fn request_switch(window: isize, request: u32) -> io::Result<()> {
    let mut response = 0;
    // SAFETY: SetLastError updates only the current thread's error state.
    unsafe { SetLastError(0) };
    // SAFETY: The window is opaque and the registered message carries only numeric identifiers.
    let sent = unsafe {
        SendMessageTimeoutW(
            ptr::with_exposed_provenance_mut(window.cast_unsigned()),
            registered_message("Goldfinch.Desktop.Switch")?,
            usize::try_from(std::process::id())
                .map_err(|_| io::Error::other("Invalid process ID"))?,
            isize::try_from(request).map_err(|_| io::Error::other("Invalid switch request"))?,
            SMTO_ABORTIFHUNG,
            2000,
            &raw mut response,
        )
    };
    if sent == 0 {
        let error = io::Error::last_os_error();
        return Err(if error.raw_os_error() == Some(0) {
            io::Error::new(
                io::ErrorKind::TimedOut,
                "The switch request did not complete.",
            )
        } else {
            error
        });
    }
    if response == 0 {
        return Err(io::Error::other(
            "The running Goldfinch instance could not accept the switch.",
        ));
    }
    Ok(())
}

/// Requests the owner window, waits for it to appear, and gives it focus.
///
/// # Errors
///
/// Returns an error if the request, wait, or focus operation fails.
pub fn show_and_focus(window: isize, timeout: Duration) -> io::Result<()> {
    let hwnd = ptr::with_exposed_provenance_mut(window.cast_unsigned());
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid window timeout"))?;
    request_show(window)?;
    loop {
        // SAFETY: Win32 validates the opaque handle without dereferencing it.
        if unsafe { IsWindow(hwnd) } == 0 {
            return Err(io::Error::other("The existing Goldfinch window closed"));
        }
        // SAFETY: These Win32 queries accept opaque window handles.
        if unsafe { IsWindowVisible(hwnd) } != 0
            // SAFETY: The handle is passed to Win32 without dereferencing it.
            && unsafe { IsIconic(hwnd) } == 0
        {
            break;
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "The existing Goldfinch window did not appear",
            ));
        }
        thread::sleep(Duration::from_millis(20));
    }
    // SAFETY: The opaque handle is validated by Win32.
    if unsafe { SetForegroundWindow(hwnd) } == 0 {
        return Err(io::Error::other(
            "Cannot focus the existing Goldfinch window",
        ));
    }
    Ok(())
}
