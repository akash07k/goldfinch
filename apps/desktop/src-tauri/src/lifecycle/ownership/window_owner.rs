use std::{
    io, ptr,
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
            SetForegroundWindow, SetPropW, WM_NCDESTROY,
        },
    },
};

pub fn is_foreground(window: isize) -> bool {
    let hwnd = window as HWND;
    unsafe { GetForegroundWindow() == hwnd && IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 }
}

struct MarkedWindow {
    marker: Vec<u16>,
    show_message: u32,
    quit_message: u32,
    show: Box<dyn Fn() + Send>,
    quit: Arc<dyn Fn() + Send + Sync>,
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

pub fn mark(window: isize, marker: &str) -> io::Result<()> {
    let marker = name(marker)?;
    let mut pid = 0;
    if unsafe { GetWindowThreadProcessId(window as HWND, &mut pid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if pid != std::process::id() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Window belongs to another process",
        ));
    }
    if unsafe { SetPropW(window as HWND, marker.as_ptr(), pid as usize as *mut _) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn unmark(window: isize, marker: &str) -> io::Result<()> {
    let marker = name(marker)?;
    if unsafe { RemovePropW(window as HWND, marker.as_ptr()) }.is_null() {
        return Err(io::Error::other("Cannot remove the owner window marker"));
    }
    Ok(())
}

fn registered_message(message: &str) -> io::Result<u32> {
    let message = name(message)?;
    let id = unsafe { RegisterWindowMessageW(message.as_ptr()) };
    if id == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(id)
    }
}

pub fn mark_until_destroyed(
    window: isize,
    marker: &str,
    show: impl Fn() + Send + 'static,
    quit: impl Fn() + Send + Sync + 'static,
) -> io::Result<()> {
    let data = Box::new(MarkedWindow {
        marker: name(marker)?,
        show_message: registered_message("Goldfinch.Desktop.ShowWindow")?,
        quit_message: registered_message("Goldfinch.Desktop.Quit")?,
        show: Box::new(show),
        quit: Arc::new(quit),
    });
    mark(window, marker)?;
    let data = Box::into_raw(data) as usize;
    if unsafe { SetWindowSubclass(window as HWND, Some(remove_on_destroy), data, data) } == 0 {
        unsafe { drop(Box::from_raw(data as *mut MarkedWindow)) };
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
    let marked = unsafe { &*(data as *const MarkedWindow) };
    if message == marked.show_message {
        (marked.show)();
        return 0;
    }
    if message == marked.quit_message {
        // Quit may destroy the window while its callback is running.
        let quit = Arc::clone(&marked.quit);
        quit();
        return 0;
    }
    if message == WM_NCDESTROY {
        if unsafe { RemovePropW(window, marked.marker.as_ptr()) }.is_null() {
            log::error!("Cannot remove the owner window marker");
        }
        if unsafe { RemoveWindowSubclass(window, Some(remove_on_destroy), id) } != 0 {
            unsafe { drop(Box::from_raw(data as *mut MarkedWindow)) };
        } else {
            log::error!("Cannot remove the owner window cleanup callback");
        }
    }
    unsafe { DefSubclassProc(window, message, wparam, lparam) }
}

pub fn find(marker: &str) -> io::Result<Option<isize>> {
    struct Search {
        marker: Vec<u16>,
        window: HWND,
    }
    unsafe extern "system" fn visit(window: HWND, parameter: LPARAM) -> i32 {
        let search = unsafe { &mut *(parameter as *mut Search) };
        let property = unsafe { GetPropW(window, search.marker.as_ptr()) } as usize;
        if property != 0 {
            let mut pid = 0;
            unsafe { GetWindowThreadProcessId(window, &mut pid) };
            if property == pid as usize {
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
    unsafe { SetLastError(0) };
    let result = unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
    if !search.window.is_null() {
        return Ok(Some(search.window as isize));
    }
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(None)
}

pub fn request_show(window: isize) -> io::Result<()> {
    if unsafe {
        PostMessageW(
            window as HWND,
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

pub fn show_and_focus(window: isize, timeout: Duration) -> io::Result<()> {
    let window = window as HWND;
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid window timeout"))?;
    request_show(window as isize)?;
    loop {
        if unsafe { IsWindow(window) } == 0 {
            return Err(io::Error::other("The existing Goldfinch window closed"));
        }
        if unsafe { IsWindowVisible(window) } != 0 && unsafe { IsIconic(window) } == 0 {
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
    if unsafe { SetForegroundWindow(window) } == 0 {
        return Err(io::Error::other(
            "Cannot focus the existing Goldfinch window",
        ));
    }
    Ok(())
}
