use std::{io, sync::Arc};

use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{IsWindow, WM_HOTKEY, WM_NCDESTROY},
    },
};

struct Shortcut {
    id: u16,
    action: Arc<dyn Fn() + Send + Sync>,
}

pub(crate) fn register(
    window: isize,
    id: u16,
    modifiers: u32,
    key: u32,
    action: impl Fn() + Send + Sync + 'static,
) -> io::Result<()> {
    let window: HWND = std::ptr::with_exposed_provenance_mut(window.cast_unsigned());
    // SAFETY: IsWindow checks the handle without dereferencing application memory.
    if window.is_null() || unsafe { IsWindow(window) } == 0 {
        return Err(io::Error::other("The main window is unavailable"));
    }
    // SAFETY: The validated window handle and hotkey parameters are passed by value.
    if unsafe { RegisterHotKey(window, i32::from(id), modifiers, key) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let shortcut = Box::new(Shortcut {
        id,
        action: Arc::new(action),
    });
    let data = Box::into_raw(shortcut).expose_provenance();
    // SAFETY: data identifies the boxed shortcut until the subclass is removed.
    if unsafe { SetWindowSubclass(window, Some(handle), data, data) } == 0 {
        // SAFETY: Installation failed, so ownership of the shortcut remains here.
        unsafe {
            drop(Box::from_raw(std::ptr::with_exposed_provenance_mut::<
                Shortcut,
            >(data)));
        }
        // SAFETY: This hotkey was registered above on the same window.
        if unsafe { UnregisterHotKey(window, i32::from(id)) } == 0 {
            return Err(io::Error::other(format!(
                "Cannot install the shortcut handler or unregister it: {}",
                io::Error::last_os_error()
            )));
        }
        return Err(io::Error::other("Cannot install the shortcut handler"));
    }
    Ok(())
}

unsafe extern "system" fn handle(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    // SAFETY: The subclass registration owns this allocation until it is removed.
    let shortcut = unsafe { &*std::ptr::with_exposed_provenance::<Shortcut>(data) };
    if message == WM_HOTKEY && wparam == usize::from(shortcut.id) {
        let action = Arc::clone(&shortcut.action);
        action();
        return 0;
    }
    if message == WM_NCDESTROY {
        // SAFETY: The shortcut belongs to this window and its ID was registered above.
        if unsafe { UnregisterHotKey(window, i32::from(shortcut.id)) } == 0 {
            log::error!(
                "Cannot unregister a global shortcut: {}",
                io::Error::last_os_error()
            );
        }
        // SAFETY: Windows invokes this callback with the installed window and subclass ID.
        if unsafe { RemoveWindowSubclass(window, Some(handle), id) } != 0 {
            // SAFETY: Successful removal transfers the boxed shortcut back to this handler once.
            unsafe {
                drop(Box::from_raw(std::ptr::with_exposed_provenance_mut::<
                    Shortcut,
                >(data)));
            }
        } else {
            log::error!("Cannot remove a global shortcut handler");
        }
    }
    // SAFETY: These are the window message parameters supplied by the subclass dispatcher.
    unsafe { DefSubclassProc(window, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        ptr,
        sync::atomic::{AtomicUsize, Ordering},
    };
    use windows_sys::Win32::UI::{
        Input::KeyboardAndMouse::{MOD_CONTROL, MOD_SHIFT, VK_F23, VK_F24},
        WindowsAndMessaging::{CreateWindowExW, DestroyWindow, SendMessageW},
    };

    fn window() -> HWND {
        let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
        // SAFETY: Both class strings are null-terminated and optional pointers are null.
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
        window
    }

    #[test]
    fn registered_shortcuts_dispatch_independently_and_reject_conflicts() {
        let first = window();
        let second = window();
        let first_count = Arc::new(AtomicUsize::new(0));
        let second_count = Arc::new(AtomicUsize::new(0));
        let action = Arc::clone(&first_count);
        register(
            first.expose_provenance().cast_signed(),
            1,
            MOD_CONTROL | MOD_SHIFT,
            u32::from(VK_F23),
            move || {
                action.fetch_add(1, Ordering::SeqCst);
            },
        )
        .expect("register first shortcut");
        let action = Arc::clone(&second_count);
        register(
            first.expose_provenance().cast_signed(),
            2,
            MOD_CONTROL | MOD_SHIFT,
            u32::from(VK_F24),
            move || {
                action.fetch_add(1, Ordering::SeqCst);
            },
        )
        .expect("register second shortcut");
        assert!(
            register(
                second.expose_provenance().cast_signed(),
                3,
                MOD_CONTROL | MOD_SHIFT,
                u32::from(VK_F23),
                || {},
            )
            .is_err(),
            "a shortcut already registered to another window must fail"
        );
        for id in [1, 2, 3] {
            // SAFETY: The first window remains live during synchronous message delivery.
            unsafe { SendMessageW(first, WM_HOTKEY, id, 0) };
        }
        assert_eq!(first_count.load(Ordering::SeqCst), 1);
        assert_eq!(second_count.load(Ordering::SeqCst), 1);
        // SAFETY: Both windows were created on this thread and are still live.
        assert_ne!(unsafe { DestroyWindow(first) }, 0);
        register(
            second.expose_provenance().cast_signed(),
            3,
            MOD_CONTROL | MOD_SHIFT,
            u32::from(VK_F23),
            || {},
        )
        .expect("destroying the first window releases its shortcut");
        // SAFETY: The second window was created on this thread and is still live.
        assert_ne!(unsafe { DestroyWindow(second) }, 0);
    }
}
