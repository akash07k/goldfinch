//! Integration tests for desktop startup ownership.
#![cfg(windows)]

use std::{
    process::Command,
    ptr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use app_lib::{
    startup_owner::{
        DEBUG_OWNER_NAME, DEBUG_WINDOW_MARKER, OWNER_NAME, RELEASE_OWNER_NAME,
        RELEASE_WINDOW_MARKER, StartupOwner, WINDOW_MARKER, acquire,
    },
    window_owner::{mark_until_destroyed, request_show},
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, DispatchMessageW, MSG, PM_REMOVE, PeekMessageW,
};

fn unique_name() -> String {
    format!(
        "goldfinch-startup-test-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock must be after the Unix epoch")
            .as_nanos()
    )
}

#[test]
fn selected_identity_matches_the_build_profile() {
    let expected = if cfg!(debug_assertions) {
        (DEBUG_OWNER_NAME, DEBUG_WINDOW_MARKER)
    } else {
        (RELEASE_OWNER_NAME, RELEASE_WINDOW_MARKER)
    };
    assert_eq!((OWNER_NAME, WINDOW_MARKER), expected);
    assert_eq!(RELEASE_OWNER_NAME, "Local\\Goldfinch.Desktop.Owner");
    assert_eq!(RELEASE_WINDOW_MARKER, "Goldfinch.Desktop.OwnerWindow");
}

#[test]
fn second_process_discovers_the_owner_without_acquiring_the_mutex() {
    if let Some(name) = std::env::var_os("GOLDFINCH_STARTUP_TEST") {
        let name = name.to_str().unwrap();
        let StartupOwner::Existing(window) =
            acquire(&format!("Local\\{name}"), name, Duration::from_secs(2)).unwrap()
        else {
            panic!("The second process acquired ownership");
        };
        request_show(window).unwrap();
        return;
    }

    let name = unique_name();
    let owner = acquire(&format!("Local\\{name}"), &name, Duration::from_secs(2)).unwrap();
    assert!(matches!(owner, StartupOwner::Owner(_)));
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
    let shown = Arc::new(AtomicBool::new(false));
    let callback_shown = Arc::clone(&shown);
    mark_until_destroyed(
        window.expose_provenance().cast_signed(),
        &name,
        move || {
            callback_shown.store(true, Ordering::SeqCst);
        },
        || {},
    )
    .unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "second_process_discovers_the_owner_without_acquiring_the_mutex",
        ])
        .env("GOLDFINCH_STARTUP_TEST", &name)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    // SAFETY: An all-zero MSG is a valid initial value for the output buffer.
    let mut message: MSG = unsafe { std::mem::zeroed() };
    // SAFETY: The message buffer is writable and the window belongs to this thread.
    while unsafe { PeekMessageW(&raw mut message, window, 0, 0, PM_REMOVE) } != 0 {
        // SAFETY: PeekMessageW initialized the message before it is dispatched.
        unsafe { DispatchMessageW(&raw const message) };
    }
    assert!(
        shown.load(Ordering::SeqCst),
        "Show request was not delivered"
    );
    // SAFETY: The window was created on this thread and has not been destroyed.
    let destroyed = unsafe { DestroyWindow(window) };
    assert_ne!(destroyed, 0);
    drop(owner);
}

#[test]
fn debug_and_release_owners_route_to_their_own_windows() {
    let suffix = unique_name();
    let debug_owner = format!("{DEBUG_OWNER_NAME}.{suffix}");
    let release_owner = format!("{RELEASE_OWNER_NAME}.{suffix}");
    let debug_marker = format!("{DEBUG_WINDOW_MARKER}.{suffix}");
    let release_marker = format!("{RELEASE_WINDOW_MARKER}.{suffix}");
    let debug = acquire(&debug_owner, &debug_marker, Duration::from_secs(1)).unwrap();
    let release = acquire(&release_owner, &release_marker, Duration::from_secs(1)).unwrap();
    assert!(matches!(debug, StartupOwner::Owner(_)));
    assert!(matches!(release, StartupOwner::Owner(_)));

    let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
    let mut windows = Vec::new();
    let mut shown = Vec::new();
    for marker in [&debug_marker, &release_marker] {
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
        let notified = Arc::new(AtomicBool::new(false));
        let callback = Arc::clone(&notified);
        mark_until_destroyed(
            window.expose_provenance().cast_signed(),
            marker,
            move || callback.store(true, Ordering::SeqCst),
            || {},
        )
        .unwrap();
        windows.push(window);
        shown.push(notified);
    }

    for (index, (owner, marker)) in [
        (&debug_owner, &debug_marker),
        (&release_owner, &release_marker),
    ]
    .into_iter()
    .enumerate()
    {
        let StartupOwner::Existing(window) =
            acquire(owner, marker, Duration::from_secs(1)).unwrap()
        else {
            panic!("An existing build acquired ownership again");
        };
        assert_eq!(window, windows[index].expose_provenance().cast_signed());
        request_show(window).unwrap();
        // SAFETY: An all-zero MSG is a valid initial value for the output buffer.
        let mut message: MSG = unsafe { std::mem::zeroed() };
        // SAFETY: The message buffer is writable and the window belongs to this thread.
        while unsafe { PeekMessageW(&raw mut message, windows[index], 0, 0, PM_REMOVE) } != 0 {
            // SAFETY: PeekMessageW initialized the message before it is dispatched.
            unsafe { DispatchMessageW(&raw const message) };
        }
        assert!(shown[index].load(Ordering::SeqCst));
        if index == 0 {
            assert!(!shown[1].load(Ordering::SeqCst));
        }
    }

    for window in windows {
        // SAFETY: Each window was created on this thread and has not been destroyed.
        assert_ne!(unsafe { DestroyWindow(window) }, 0);
    }
    drop(debug);
    assert!(matches!(
        acquire(&debug_owner, &debug_marker, Duration::from_secs(1)).unwrap(),
        StartupOwner::Owner(_)
    ));
    assert!(matches!(
        acquire(&release_owner, &release_marker, Duration::from_millis(50)),
        Err(error) if error.kind() == std::io::ErrorKind::TimedOut
    ));
    drop(release);
}

#[test]
fn a_held_owner_without_a_window_times_out() {
    let name = unique_name();
    let mutex = format!("Local\\{name}");
    let _owner = acquire(&mutex, &name, Duration::from_secs(1)).unwrap();
    let Err(error) = acquire(&mutex, &name, Duration::from_millis(50)) else {
        panic!("a second owner was admitted");
    };
    assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
}

#[test]
fn second_launch_waits_for_a_window_still_being_created() {
    let name = unique_name();
    let mutex = format!("Local\\{name}");
    let _owner = acquire(&mutex, &name, Duration::from_secs(1)).unwrap();
    let (release, received) = std::sync::mpsc::channel();
    let marker = name.clone();
    let thread = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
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
        mark_until_destroyed(
            window.expose_provenance().cast_signed(),
            &marker,
            || {},
            || {},
        )
        .unwrap();
        received.recv_timeout(Duration::from_secs(3)).unwrap();
        // SAFETY: The window was created on this thread and has not been destroyed.
        let destroyed = unsafe { DestroyWindow(window) };
        assert_ne!(destroyed, 0);
    });
    assert!(matches!(
        acquire(&mutex, &name, Duration::from_secs(2)).unwrap(),
        StartupOwner::Existing(_)
    ));
    release.send(()).unwrap();
    thread.join().unwrap();
}

#[test]
fn ownership_can_be_reacquired_after_the_old_owner_exits() {
    let name = unique_name();
    let mutex = format!("Local\\{name}");
    let owner = acquire(&mutex, &name, Duration::from_secs(1)).unwrap();
    let thread = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        drop(owner);
    });
    assert!(matches!(
        acquire(&mutex, &name, Duration::from_secs(2)).unwrap(),
        StartupOwner::Owner(_)
    ));
    thread.join().unwrap();
}
