#![cfg(windows)]

use std::{
    ptr,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use app_lib::window_owner::{find, mark, mark_until_destroyed, show_and_focus, unmark};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::{CreateWindowExW, DestroyWindow, GetPropW, SetPropW, WM_NCDESTROY},
    },
};

#[test]
fn finds_only_a_marked_window_owned_by_the_process() {
    let marker = format!(
        "goldfinch-test-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    assert!(find(&marker).unwrap().is_none());
    let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
    let window = unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            class.as_ptr(),
            0,
            0,
            0,
            1,
            1,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null(),
        )
    };
    assert!(!window.is_null());
    mark(window as isize, &marker).unwrap();
    assert_eq!(find(&marker).unwrap(), Some(window as isize));
    let wide_marker: Vec<u16> = marker.encode_utf16().chain([0]).collect();
    assert_ne!(
        unsafe {
            SetPropW(
                window,
                wide_marker.as_ptr(),
                (std::process::id() as usize + 1) as *mut _,
            )
        },
        0
    );
    assert!(find(&marker).unwrap().is_none());
    unmark(window as isize, &marker).unwrap();
    assert!(find(&marker).unwrap().is_none());
    assert_ne!(unsafe { DestroyWindow(window) }, 0);
}

#[test]
fn reports_invalid_markers_and_windows() {
    assert!(find("").is_err());
    assert!(find("bad\0marker").is_err());
    assert!(mark(0, "marker").is_err());
    assert!(show_and_focus(0, Duration::from_millis(1)).is_err());
}

#[test]
fn removes_the_marker_before_native_window_destruction_finishes() {
    struct Probe {
        marker: Vec<u16>,
        removed: bool,
    }
    unsafe extern "system" fn observe(
        window: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _: usize,
        data: usize,
    ) -> LRESULT {
        if message == WM_NCDESTROY {
            let probe = unsafe { &mut *(data as *mut Probe) };
            probe.removed = unsafe { GetPropW(window, probe.marker.as_ptr()) }.is_null();
        }
        unsafe { DefSubclassProc(window, message, wparam, lparam) }
    }

    let marker = format!("goldfinch-destroy-test-{}", std::process::id());
    let mut probe = Probe {
        marker: marker.encode_utf16().chain([0]).collect(),
        removed: false,
    };
    let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
    let window = unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            class.as_ptr(),
            0,
            0,
            0,
            1,
            1,
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null_mut(),
            ptr::null(),
        )
    };
    assert!(!window.is_null());
    assert_ne!(
        unsafe { SetWindowSubclass(window, Some(observe), 1, &mut probe as *mut Probe as usize) },
        0
    );
    let other_thread_marker = marker.clone();
    let handle = window as isize;
    assert!(
        std::thread::spawn(move || mark_until_destroyed(
            handle,
            &other_thread_marker,
            || {},
            || {}
        ))
        .join()
        .unwrap()
        .is_err()
    );
    assert!(find(&marker).unwrap().is_none());
    mark_until_destroyed(window as isize, &marker, || {}, || {}).unwrap();
    assert_eq!(find(&marker).unwrap(), Some(window as isize));
    assert_ne!(unsafe { DestroyWindow(window) }, 0);
    assert!(probe.removed);
}
