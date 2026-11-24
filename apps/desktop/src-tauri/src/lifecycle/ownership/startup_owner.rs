use std::{
    io, thread,
    time::{Duration, Instant},
};

use crate::{
    session_owner::{SessionOwner, try_acquire},
    window_owner,
};

pub const OWNER_NAME: &str = "Local\\Goldfinch.Desktop.Owner";
pub const WINDOW_MARKER: &str = "Goldfinch.Desktop.OwnerWindow";

pub enum StartupOwner {
    Owner(SessionOwner),
    Existing(isize),
}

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
