//! Integration tests for locating and managing the owner window.
#![cfg(windows)]

use std::{
    ptr,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use app_lib::window_owner::{
    find, mark, mark_until_destroyed, process_id, request_switch, show_and_focus, unmark,
};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetPropW, RegisterWindowMessageW, SendMessageW,
            SetPropW, WM_NCDESTROY,
        },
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
    // SAFETY: Both strings are null-terminated and the optional handles are null.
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
    let handle = window.expose_provenance().cast_signed();
    mark(handle, &marker).unwrap();
    assert_eq!(find(&marker).unwrap(), Some(handle));
    let wide_marker: Vec<u16> = marker.encode_utf16().chain([0]).collect();
    let wrong_pid = usize::try_from(std::process::id()).unwrap() + 1;
    // SAFETY: The window and null-terminated marker are live; the property is an opaque value.
    let changed = unsafe {
        SetPropW(
            window,
            wide_marker.as_ptr(),
            ptr::without_provenance_mut(wrong_pid),
        )
    };
    assert_ne!(changed, 0);
    assert!(find(&marker).unwrap().is_none());
    unmark(handle, &marker).unwrap();
    assert!(find(&marker).unwrap().is_none());
    // SAFETY: The window was created on this thread and has not been destroyed.
    let destroyed = unsafe { DestroyWindow(window) };
    assert_ne!(destroyed, 0);
}

#[test]
fn reports_invalid_markers_and_windows() {
    assert!(find("").is_err());
    assert!(find("bad\0marker").is_err());
    assert!(mark(0, "marker").is_err());
    assert!(show_and_focus(0, Duration::from_millis(1)).is_err());
}

#[test]
fn switch_requests_reach_the_owner_and_report_rejection() {
    let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
    // SAFETY: Both strings are null-terminated and the optional handles are null.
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
    let handle = window.expose_provenance().cast_signed();
    let request_seen = Arc::new(AtomicU32::new(0));
    let pid_seen = Arc::new(AtomicU32::new(0));
    let callback_seen = Arc::clone(&request_seen);
    let callback_pid = Arc::clone(&pid_seen);
    mark_until_destroyed(
        handle,
        &format!("goldfinch-switch-test-{}", std::process::id()),
        || {},
        || {},
        move |pid, request| {
            callback_pid.store(pid, Ordering::SeqCst);
            callback_seen.store(request, Ordering::SeqCst);
            request == 42
        },
    )
    .unwrap();
    assert_eq!(process_id(handle).unwrap(), std::process::id());
    request_switch(handle, 42).unwrap();
    assert_eq!(pid_seen.load(Ordering::SeqCst), std::process::id());
    assert_eq!(request_seen.load(Ordering::SeqCst), 42);
    assert!(request_switch(handle, 43).is_err());
    assert_eq!(request_seen.load(Ordering::SeqCst), 43);
    // SAFETY: The window was created on this thread and has not been destroyed.
    assert_ne!(unsafe { DestroyWindow(window) }, 0);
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
            // SAFETY: The subclass stores the live probe pointer until synchronous destruction.
            let probe = unsafe { &mut *ptr::with_exposed_provenance_mut::<Probe>(data) };
            // SAFETY: The window and probe's null-terminated marker are live during the callback.
            probe.removed = unsafe { GetPropW(window, probe.marker.as_ptr()) }.is_null();
        }
        // SAFETY: Forward the subclass callback's original message and parameters.
        unsafe { DefSubclassProc(window, message, wparam, lparam) }
    }

    let marker = format!("goldfinch-destroy-test-{}", std::process::id());
    let mut probe = Probe {
        marker: marker.encode_utf16().chain([0]).collect(),
        removed: false,
    };
    let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
    // SAFETY: Both strings are null-terminated and the optional handles are null.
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
    let probe_data = (&raw mut probe).expose_provenance();
    // SAFETY: The window belongs to this thread and the probe outlives window destruction.
    let installed = unsafe { SetWindowSubclass(window, Some(observe), 1, probe_data) };
    assert_ne!(installed, 0);
    let other_thread_marker = marker.clone();
    let handle = window.expose_provenance().cast_signed();
    assert!(
        std::thread::spawn(move || mark_until_destroyed(
            handle,
            &other_thread_marker,
            || {},
            || {},
            |_, _| false
        ))
        .join()
        .unwrap()
        .is_err()
    );
    assert!(find(&marker).unwrap().is_none());
    mark_until_destroyed(handle, &marker, || {}, || {}, |_, _| false).unwrap();
    assert_eq!(find(&marker).unwrap(), Some(handle));
    // SAFETY: The window belongs to this thread and the callback's probe is still live.
    let destroyed = unsafe { DestroyWindow(window) };
    assert_ne!(destroyed, 0);
    assert!(probe.removed);
}

#[test]
fn show_callback_stays_alive_if_it_destroys_its_window() {
    struct DropFlag(Arc<AtomicBool>);
    impl Drop for DropFlag {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
    // SAFETY: Both strings are NUL-terminated and the remaining optional pointers are null.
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
    let dropped = Arc::new(AtomicBool::new(false));
    let premature = Arc::new(AtomicBool::new(false));
    let destroyed = Arc::new(AtomicBool::new(false));
    let marker = format!("goldfinch-reentrant-show-test-{}", std::process::id());
    let guard = DropFlag(Arc::clone(&dropped));
    let result = Arc::clone(&premature);
    let destruction = Arc::clone(&destroyed);
    let handle = window.expose_provenance().cast_signed();
    mark_until_destroyed(
        handle,
        &marker,
        move || {
            let alive = Arc::clone(&guard.0);
            let result = Arc::clone(&result);
            let destruction = Arc::clone(&destruction);
            // SAFETY: This callback runs on the thread that owns the window.
            let ok =
                unsafe { DestroyWindow(ptr::with_exposed_provenance_mut(handle.cast_unsigned())) };
            destruction.store(ok != 0, Ordering::SeqCst);
            result.store(alive.load(Ordering::SeqCst), Ordering::SeqCst);
        },
        || {},
        |_, _| false,
    )
    .unwrap();
    let name: Vec<u16> = "Goldfinch.Desktop.ShowWindow"
        .encode_utf16()
        .chain([0])
        .collect();
    // SAFETY: The registered name is NUL-terminated and the window is valid here.
    let message = unsafe { RegisterWindowMessageW(name.as_ptr()) };
    assert_ne!(message, 0);
    // SAFETY: The message has no pointer arguments and is sent to our own window.
    unsafe { SendMessageW(window, message, 0, 0) };
    assert!(destroyed.load(Ordering::SeqCst));
    assert!(!premature.load(Ordering::SeqCst));
    assert!(dropped.load(Ordering::SeqCst));
}
