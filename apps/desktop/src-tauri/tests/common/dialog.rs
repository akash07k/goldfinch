#![allow(
    dead_code,
    reason = "Each integration test uses a subset of the shared helpers"
)]

use std::{
    io, ptr, thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    UI::WindowsAndMessaging::{
        DM_GETDEFID, EnumChildWindows, EnumWindows, GetClassNameW, GetWindowTextW,
        GetWindowThreadProcessId, IDOK, PostMessageW, RegisterWindowMessageW, SendMessageW,
        WM_COMMAND,
    },
};

struct Search<'a> {
    process: u32,
    expected: &'a str,
    matched: bool,
    window: HWND,
}

fn belongs_to(window: HWND, process: u32) -> bool {
    let mut owner = 0;
    // SAFETY: The handle is supplied by Win32 and owner is writable.
    unsafe { GetWindowThreadProcessId(window, &raw mut owner) };
    owner == process
}

unsafe extern "system" fn child(window: HWND, data: LPARAM) -> i32 {
    // SAFETY: The enumeration passes the live, exclusively borrowed search state.
    let search =
        unsafe { &mut *ptr::with_exposed_provenance_mut::<Search<'_>>(data.cast_unsigned()) };
    let mut text = [0u16; 2048];
    let capacity = i32::try_from(text.len()).expect("dialog text buffer fits in i32");
    // SAFETY: Win32 writes at most capacity UTF-16 units into the live buffer.
    let len = unsafe { GetWindowTextW(window, text.as_mut_ptr(), capacity) };
    let len = usize::try_from(len).expect("GetWindowTextW returns a non-negative length");
    if String::from_utf16_lossy(&text[..len]).contains(search.expected) {
        search.matched = true;
    }
    1
}

unsafe extern "system" fn top_level(window: HWND, data: LPARAM) -> i32 {
    let search = ptr::with_exposed_provenance_mut::<Search<'_>>(data.cast_unsigned());
    // SAFETY: The enumeration passes a live search pointer; this read ends before recursion.
    if !belongs_to(window, unsafe { (*search).process }) {
        return 1;
    }
    let mut class = [0u16; 32];
    let capacity = i32::try_from(class.len()).expect("dialog class buffer fits in i32");
    // SAFETY: Win32 writes at most capacity UTF-16 units into the live buffer.
    let len = unsafe { GetClassNameW(window, class.as_mut_ptr(), capacity) };
    let len = usize::try_from(len).expect("GetClassNameW returns a non-negative length");
    if String::from_utf16_lossy(&class[..len]) != "#32770" {
        return 1;
    }
    // SAFETY: Child enumeration is synchronous and receives the same live search pointer.
    unsafe { EnumChildWindows(window, Some(child), data) };
    // SAFETY: The synchronous child enumeration has returned and the search remains live.
    if unsafe { (*search).matched } {
        // SAFETY: No nested callback holds a borrow of the search now.
        unsafe { (*search).window = window };
        return 0;
    }
    1
}

struct TitleSearch<'a> {
    process: u32,
    title: &'a str,
    window: HWND,
}

unsafe extern "system" fn top_level_title(window: HWND, data: LPARAM) -> i32 {
    // SAFETY: The enumeration passes the live, exclusively borrowed search state.
    let search =
        unsafe { &mut *ptr::with_exposed_provenance_mut::<TitleSearch<'_>>(data.cast_unsigned()) };
    if !belongs_to(window, search.process) {
        return 1;
    }
    let mut title = [0u16; 256];
    let capacity = i32::try_from(title.len()).expect("window title buffer fits in i32");
    // SAFETY: Win32 writes at most capacity UTF-16 units into the live buffer.
    let len = unsafe { GetWindowTextW(window, title.as_mut_ptr(), capacity) };
    let len = usize::try_from(len).expect("GetWindowTextW returns a non-negative length");
    if String::from_utf16_lossy(&title[..len]) == search.title {
        search.window = window;
        return 0;
    }
    1
}

pub(crate) fn find_own_window(title: &str) -> io::Result<Option<isize>> {
    let mut search = TitleSearch {
        process: std::process::id(),
        title,
        window: std::ptr::null_mut(),
    };
    // SAFETY: Enumeration is synchronous and search remains live until it returns.
    let result = unsafe {
        EnumWindows(
            Some(top_level_title),
            ptr::from_mut(&mut search).expose_provenance().cast_signed(),
        )
    };
    if result == 0 && search.window.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok((!search.window.is_null()).then_some(search.window.addr().cast_signed()))
}

pub(crate) fn dismiss_error(expected: &str, deadline: Instant) {
    choose(expected, IDOK, None, deadline);
}

pub(crate) fn request_external_quit(window: HWND) {
    let name: Vec<u16> = "Goldfinch.Desktop.Quit".encode_utf16().chain([0]).collect();
    // SAFETY: The UTF-16 message name is NUL-terminated and lives through the call.
    let message = unsafe { RegisterWindowMessageW(name.as_ptr()) };
    assert_ne!(message, 0, "could not register the external quit message");
    // SAFETY: The window is an opaque handle and the registered message has no pointer arguments.
    let posted = unsafe { PostMessageW(window, message, 0, 0) };
    assert_ne!(posted, 0, "could not post the external quit message");
}

pub(crate) fn wait_for_text(expected: &str, deadline: Instant) -> isize {
    let mut search = Search {
        process: std::process::id(),
        expected,
        matched: false,
        window: std::ptr::null_mut(),
    };
    loop {
        // SAFETY: Enumeration is synchronous and search remains live until it returns.
        unsafe {
            EnumWindows(
                Some(top_level),
                ptr::from_mut(&mut search).expose_provenance().cast_signed(),
            )
        };
        if !search.window.is_null() {
            return search.window.addr().cast_signed();
        }
        assert!(
            Instant::now() < deadline,
            "Expected error dialog was not shown: {expected}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

pub(crate) fn choose(expected: &str, button: i32, default: Option<i32>, deadline: Instant) {
    let window =
        ptr::with_exposed_provenance_mut(wait_for_text(expected, deadline).cast_unsigned());
    if let Some(default) = default {
        // SAFETY: The message has no pointer arguments and the window is an opaque handle.
        let result = unsafe { SendMessageW(window, DM_GETDEFID, 0, 0) };
        assert_eq!(
            result.cast_unsigned() & 0xffff,
            usize::try_from(default).expect("dialog button IDs are non-negative"),
            "unexpected default dialog button"
        );
    }
    let button = usize::try_from(button).expect("dialog button IDs are non-negative");
    // SAFETY: The command carries only a numeric button ID and the handle is opaque.
    let posted = unsafe { PostMessageW(window, WM_COMMAND, button, 0) };
    assert_ne!(posted, 0, "could not post a response to the dialog");
}
