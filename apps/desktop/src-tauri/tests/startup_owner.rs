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
    startup_owner::{StartupOwner, acquire},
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
            .unwrap()
            .as_nanos()
    )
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
        window as isize,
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
    let mut message: MSG = unsafe { std::mem::zeroed() };
    while unsafe { PeekMessageW(&mut message, window, 0, 0, PM_REMOVE) } != 0 {
        unsafe { DispatchMessageW(&message) };
    }
    assert!(
        shown.load(Ordering::SeqCst),
        "Show request was not delivered"
    );
    assert_ne!(unsafe { DestroyWindow(window) }, 0);
    drop(owner);
}

#[test]
fn a_held_owner_without_a_window_times_out() {
    let name = unique_name();
    let mutex = format!("Local\\{name}");
    let _owner = acquire(&mutex, &name, Duration::from_secs(1)).unwrap();
    let error = match acquire(&mutex, &name, Duration::from_millis(50)) {
        Ok(_) => panic!("a second owner was admitted"),
        Err(error) => error,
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
        mark_until_destroyed(window as isize, &marker, || {}, || {}).unwrap();
        received.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_ne!(unsafe { DestroyWindow(window) }, 0);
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
