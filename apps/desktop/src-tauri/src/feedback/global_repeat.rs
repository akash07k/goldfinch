use std::{
    io,
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::Duration,
};

use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{
            MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, RegisterHotKey, UnregisterHotKey, VK_F9,
        },
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{IsWindow, WM_HOTKEY, WM_NCDESTROY},
    },
};

const REPEAT_ID: u16 = 0x4746;
const REPEAT_TIMEOUT: Duration = Duration::from_secs(3);
type Repeat = Arc<dyn Fn() + Send + Sync>;

/// Coordinates a single outstanding repeat request with the frontend.
#[derive(Debug, Default)]
pub struct RepeatSync {
    state: Mutex<RepeatState>,
}

#[derive(Debug, Default)]
struct RepeatState {
    next: u64,
    pending: Option<(u64, Sender<()>)>,
}

struct RepeatRequest {
    id: u64,
    reply: Receiver<()>,
}

impl RepeatSync {
    fn begin(&self) -> io::Result<Option<RepeatRequest>> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Repeat coordination is unavailable"))?;
        if state.pending.is_some() {
            return Ok(None);
        }
        state.next = state
            .next
            .checked_add(1)
            .ok_or_else(|| io::Error::other("Repeat request sequence exhausted"))?;
        let id = state.next;
        let (sender, reply) = mpsc::channel();
        state.pending = Some((id, sender));
        Ok(Some(RepeatRequest { id, reply }))
    }

    fn cancel(&self, id: u64) -> io::Result<bool> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Repeat coordination is unavailable"))?;
        if state
            .pending
            .as_ref()
            .is_some_and(|(current, _)| *current == id)
        {
            state.pending.take();
            return Ok(true);
        }
        Ok(false)
    }

    /// Completes an active repeat request when delivery succeeds.
    ///
    /// # Errors
    ///
    /// Returns an error if the request is stale, delivery fails, or the requester disconnected.
    ///
    /// # Panics
    ///
    /// Panics if the active request unexpectedly disappears while the state is locked.
    pub fn respond(&self, id: u64, deliver: impl FnOnce() -> io::Result<bool>) -> io::Result<bool> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Repeat coordination is unavailable"))?;
        if state
            .pending
            .as_ref()
            .is_none_or(|(current, _)| *current != id)
        {
            return Err(io::Error::other("The repeat request is no longer active"));
        }
        if !deliver()? {
            return Ok(false);
        }
        let (_, sender) = state.pending.take().expect("checked above");
        sender
            .send(())
            .map_err(|_| io::Error::other("The repeat request was interrupted"))?;
        Ok(true)
    }
}

/// Requests the latest announcement from the frontend without blocking the caller.
///
/// # Errors
///
/// Returns an error if coordination, thread creation, or uncertainty reporting fails.
pub fn request(
    app: &AppHandle,
    sync: Arc<RepeatSync>,
    feedback: Arc<crate::feedback_delivery::FeedbackDelivery>,
) -> io::Result<()> {
    let request = match sync.begin() {
        Ok(request) => request,
        Err(error) => {
            feedback.repeat_unavailable()?;
            return Err(error);
        }
    };
    let Some(request) = request else {
        return Ok(());
    };
    let app = app.clone();
    let cancel_sync = Arc::clone(&sync);
    let cancel_feedback = Arc::clone(&feedback);
    let id = request.id;
    if let Err(error) = thread::Builder::new()
        .name("announcement-repeat".into())
        .spawn(move || {
            let dispatched = app
                .get_webview_window("main")
                .ok_or_else(|| io::Error::other("The main window is unavailable"))
                .and_then(|window| {
                    window
                        .eval(format!(
                            "window.dispatchEvent(new CustomEvent('goldfinch:repeat-history', {{detail:\"{}\"}}));",
                            request.id
                        ))
                        .map_err(|error| {
                            io::Error::other(format!("Cannot contact the frontend: {error}"))
                        })
                });
            if let Err(error) = &dispatched {
                feedback.report("announcement-repeat", error.to_string());
            }
            if dispatched.is_err() || request.reply.recv_timeout(REPEAT_TIMEOUT).is_err() {
                match sync.cancel(request.id) {
                    Ok(true) => {
                        if let Err(error) = feedback.repeat_unavailable() {
                            feedback.report(
                                "announcement-repeat",
                                format!("Cannot report repeat uncertainty: {error}"),
                            );
                        }
                    }
                    Ok(false) => {}
                    Err(error) => feedback.report(
                        "announcement-repeat",
                        format!("Cannot finish repeat request: {error}"),
                    ),
                }
            }
        })
    {
        if cancel_sync.cancel(id)? {
            cancel_feedback.repeat_unavailable()?;
        }
        return Err(error);
    }
    Ok(())
}

/// Registers the repeat shortcut and attaches its handler to the window.
///
/// # Errors
///
/// Returns an error if the window is unavailable or shortcut registration fails.
pub fn register(window: isize, repeat: impl Fn() + Send + Sync + 'static) -> io::Result<()> {
    let window: HWND = std::ptr::with_exposed_provenance_mut(window.cast_unsigned());
    // SAFETY: IsWindow checks the handle without dereferencing application memory.
    if window.is_null() || unsafe { IsWindow(window) } == 0 {
        return Err(io::Error::other("The main window is unavailable"));
    }
    // SAFETY: The validated window handle and hotkey parameters are passed by value.
    if unsafe {
        RegisterHotKey(
            window,
            i32::from(REPEAT_ID),
            MOD_ALT | MOD_CONTROL | MOD_NOREPEAT,
            u32::from(VK_F9),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let repeat: Box<Repeat> = Box::new(Arc::new(repeat));
    let data = Box::into_raw(repeat).expose_provenance();
    // SAFETY: data identifies the boxed callback until the subclass is removed.
    if unsafe { SetWindowSubclass(window, Some(handle), data, data) } == 0 {
        // SAFETY: Installation failed, so ownership of the callback remains here.
        unsafe {
            drop(Box::from_raw(
                std::ptr::with_exposed_provenance_mut::<Repeat>(data),
            ));
        }
        // SAFETY: This hotkey was registered above on the same window.
        if unsafe { UnregisterHotKey(window, i32::from(REPEAT_ID)) } == 0 {
            return Err(io::Error::other(format!(
                "Cannot install the repeat shortcut handler or unregister it: {}",
                io::Error::last_os_error()
            )));
        }
        return Err(io::Error::other(
            "Cannot install the repeat shortcut handler",
        ));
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
    if message == WM_HOTKEY && wparam == usize::from(REPEAT_ID) {
        // SAFETY: A successful subclass installation keeps this boxed callback alive.
        let repeat = Arc::clone(unsafe { &*std::ptr::with_exposed_provenance::<Repeat>(data) });
        repeat();
        return 0;
    }
    if message == WM_NCDESTROY {
        // SAFETY: The shortcut belongs to this window and its ID was registered above.
        if unsafe { UnregisterHotKey(window, i32::from(REPEAT_ID)) } == 0 {
            log::error!(
                "Cannot unregister the repeat shortcut: {}",
                io::Error::last_os_error()
            );
        }
        // SAFETY: Windows invokes this callback with the installed window and subclass ID.
        if unsafe { RemoveWindowSubclass(window, Some(handle), id) } != 0 {
            // SAFETY: Successful removal transfers the boxed callback back to this handler once.
            unsafe {
                drop(Box::from_raw(
                    std::ptr::with_exposed_provenance_mut::<Repeat>(data),
                ));
            }
        } else {
            log::error!("Cannot remove the repeat shortcut handler");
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
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, SendMessageW,
    };

    #[test]
    fn pending_repeat_retries_changed_history_and_completes_only_once() {
        let sync = RepeatSync::default();
        let request = sync.begin().unwrap().unwrap();
        assert!(sync.begin().unwrap().is_none());
        assert!(!sync.respond(request.id, || Ok(false)).unwrap());
        assert!(request.reply.try_recv().is_err());
        assert!(sync.respond(request.id, || Ok(true)).unwrap());
        assert_eq!(request.reply.recv_timeout(Duration::ZERO).unwrap(), ());
        assert!(!sync.cancel(request.id).unwrap());
        assert!(
            sync.respond(request.id, || panic!("duplicate repeat"))
                .is_err()
        );
    }

    #[test]
    fn expired_reply_cannot_complete_a_new_request() {
        let sync = RepeatSync::default();
        let old = sync.begin().unwrap().unwrap();
        assert!(sync.cancel(old.id).unwrap());
        let current = sync.begin().unwrap().unwrap();
        assert!(sync.respond(old.id, || panic!("stale repeat")).is_err());
        assert!(sync.respond(current.id, || Ok(true)).unwrap());
        assert_eq!(current.reply.recv_timeout(Duration::ZERO).unwrap(), ());
    }

    #[test]
    fn shortcut_messages_dispatch_only_for_repeat() {
        let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
        // SAFETY: Both class strings are null-terminated and the remaining optional pointers are null.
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
        let count = Arc::new(AtomicUsize::new(0));
        let repeat_count = Arc::clone(&count);
        let repeat: Box<Repeat> = Box::new(Arc::new(move || {
            repeat_count.fetch_add(1, Ordering::SeqCst);
        }));
        let data = Box::into_raw(repeat).expose_provenance();
        // SAFETY: The window belongs to this thread and data identifies the live boxed callback.
        let installed = unsafe { SetWindowSubclass(window, Some(handle), data, data) };
        assert_ne!(installed, 0);
        // SAFETY: The window and subclass remain live during synchronous message delivery.
        unsafe { SendMessageW(window, WM_HOTKEY, usize::from(REPEAT_ID + 1), 0) };
        // SAFETY: The window and subclass remain live during synchronous message delivery.
        unsafe { SendMessageW(window, WM_HOTKEY, usize::from(REPEAT_ID), 0) };
        assert_eq!(count.load(Ordering::SeqCst), 1);
        // SAFETY: This removes the subclass installed above on the same thread.
        let removed = unsafe { RemoveWindowSubclass(window, Some(handle), data) };
        assert_ne!(removed, 0);
        // SAFETY: The subclass was removed, so ownership of the boxed callback returns here.
        unsafe {
            drop(Box::from_raw(ptr::with_exposed_provenance_mut::<Repeat>(
                data,
            )));
        }
        // SAFETY: The window was created on this thread and has not been destroyed.
        let destroyed = unsafe { DestroyWindow(window) };
        assert_ne!(destroyed, 0);
    }

    #[test]
    fn rejects_a_missing_window_without_registering_a_thread_hotkey() {
        assert!(register(0, || {}).is_err());
    }
}
