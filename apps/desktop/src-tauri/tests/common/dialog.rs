#![allow(
    dead_code,
    reason = "Each integration test uses a subset of the shared helpers"
)]

use std::{
    io, thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    System::Threading::GetCurrentProcessId,
    UI::WindowsAndMessaging::{
        DM_GETDEFID, EnumChildWindows, EnumWindows, GetClassNameW, GetWindowTextW,
        GetWindowThreadProcessId, IDOK, PostMessageW, SendMessageW, WM_COMMAND,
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
    unsafe { GetWindowThreadProcessId(window, &mut owner) };
    owner == process
}

unsafe extern "system" fn child(window: HWND, data: LPARAM) -> i32 {
    let search = unsafe { &mut *(data as *mut Search<'_>) };
    let mut text = [0u16; 2048];
    let len = unsafe { GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32) };
    if String::from_utf16_lossy(&text[..len as usize]).contains(search.expected) {
        search.matched = true;
    }
    1
}

unsafe extern "system" fn top_level(window: HWND, data: LPARAM) -> i32 {
    let search = data as *mut Search<'_>;
    if !belongs_to(window, unsafe { (*search).process }) {
        return 1;
    }
    let mut class = [0u16; 32];
    let len = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
    if String::from_utf16_lossy(&class[..len as usize]) != "#32770" {
        return 1;
    }
    unsafe { EnumChildWindows(window, Some(child), data) };
    if unsafe { (*search).matched } {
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
    let search = unsafe { &mut *(data as *mut TitleSearch<'_>) };
    if !belongs_to(window, search.process) {
        return 1;
    }
    let mut title = [0u16; 256];
    let len = unsafe { GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32) };
    if String::from_utf16_lossy(&title[..len as usize]) == search.title {
        search.window = window;
        return 0;
    }
    1
}

pub fn find_own_window(title: &str) -> io::Result<Option<isize>> {
    let mut search = TitleSearch {
        process: unsafe { GetCurrentProcessId() },
        title,
        window: std::ptr::null_mut(),
    };
    let result = unsafe { EnumWindows(Some(top_level_title), &mut search as *mut _ as LPARAM) };
    if result == 0 && search.window.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok((!search.window.is_null()).then_some(search.window as isize))
}

pub fn dismiss_error(expected: &str, deadline: Instant) {
    choose(expected, IDOK, None, deadline);
}

pub fn wait_for_text(expected: &str, deadline: Instant) -> isize {
    let mut search = Search {
        process: unsafe { GetCurrentProcessId() },
        expected,
        matched: false,
        window: std::ptr::null_mut(),
    };
    loop {
        unsafe { EnumWindows(Some(top_level), &mut search as *mut _ as LPARAM) };
        if !search.window.is_null() {
            return search.window as isize;
        }
        assert!(
            Instant::now() < deadline,
            "Expected error dialog was not shown: {expected}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

pub fn choose(expected: &str, button: i32, default: Option<i32>, deadline: Instant) {
    let window = wait_for_text(expected, deadline) as HWND;
    if let Some(default) = default {
        let result = unsafe { SendMessageW(window, DM_GETDEFID, 0, 0) };
        assert_eq!(result as usize & 0xffff, default as usize);
    }
    assert_ne!(
        unsafe { PostMessageW(window, WM_COMMAND, button as usize, 0) },
        0
    );
}
