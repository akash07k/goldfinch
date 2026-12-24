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
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, VK_F9};

const REPEAT_ID: u16 = 0x4746;
const REPEAT_TIMEOUT: Duration = Duration::from_secs(3);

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
            let window = app.get_webview_window("main");
            // The startup document cannot answer, so say so instead of timing out.
            if window.as_ref().is_some_and(|window| {
                window
                    .url()
                    .is_ok_and(|url| crate::bootstrap::is_bootstrap_document(window.label(), &url))
            }) {
                if let Err(error) = sync
                    .cancel(request.id)
                    .and_then(|_| feedback.repeat_on_startup())
                {
                    feedback.report(
                        "announcement-repeat",
                        format!("Cannot answer repeat during startup: {error}"),
                    );
                }
                return;
            }
            let dispatched = window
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
    crate::global_shortcut::register(
        window,
        REPEAT_ID,
        MOD_ALT | MOD_CONTROL | MOD_NOREPEAT,
        u32::from(VK_F9),
        repeat,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn rejects_a_missing_window_without_registering_a_thread_hotkey() {
        assert!(register(0, || {}).is_err());
    }
}
