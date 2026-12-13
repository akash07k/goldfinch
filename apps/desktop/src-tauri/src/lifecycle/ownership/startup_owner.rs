use std::{
    io, thread,
    time::{Duration, Instant},
};

use crate::{
    session_owner::{SessionOwner, try_acquire},
    window_owner,
};

/// Ownership marker for release builds.
pub const RELEASE_OWNER_NAME: &str = "Local\\Goldfinch.Desktop.Owner";
/// Ownership marker for debug builds.
pub const DEBUG_OWNER_NAME: &str = "Local\\Goldfinch.Desktop.Debug.Owner";
/// Window marker for release builds.
pub const RELEASE_WINDOW_MARKER: &str = "Goldfinch.Desktop.OwnerWindow";
/// Window marker for debug builds.
pub const DEBUG_WINDOW_MARKER: &str = "Goldfinch.Desktop.Debug.OwnerWindow";

/// Name of the per-session ownership marker used by this build.
pub const OWNER_NAME: &str = if cfg!(debug_assertions) {
    DEBUG_OWNER_NAME
} else {
    RELEASE_OWNER_NAME
};
/// Marker identifying the window owned by this build.
pub const WINDOW_MARKER: &str = if cfg!(debug_assertions) {
    DEBUG_WINDOW_MARKER
} else {
    RELEASE_WINDOW_MARKER
};

/// Result of selecting the desktop instance responsible for startup.
#[derive(Debug)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
pub enum StartupOwner {
    /// The caller created and retains the ownership marker.
    Owner(SessionOwner),
    /// Another instance owns the marker and has this window handle.
    Existing(isize),
}

/// Acquires ownership or finds the existing owner's window before `timeout`.
///
/// # Errors
///
/// Returns an error if ownership or window discovery fails, the timeout cannot
/// be represented, or the existing owner's window does not appear in time.
pub fn acquire(owner_name: &str, marker: &str, timeout: Duration) -> io::Result<StartupOwner> {
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid ownership timeout"))?;
    loop {
        if let Some(owner) = try_acquire(owner_name)? {
            return Ok(StartupOwner::Owner(owner));
        }
        if let Some(window) = window_owner::find(marker)? {
            return Ok(StartupOwner::Existing(window));
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Another Goldfinch instance or its backend is still running, but its window could not be found. Wait for it to exit and try again.",
            ));
        }
        thread::sleep(remaining.min(Duration::from_millis(50)));
    }
}
