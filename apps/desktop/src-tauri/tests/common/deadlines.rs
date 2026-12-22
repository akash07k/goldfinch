//! Time limits shared by the native tests. Hosted runners are much slower than
//! developer machines, so these only bound a hang and are not performance checks.

#![allow(
    dead_code,
    reason = "Each test crate uses a subset of the shared limits"
)]

use std::time::Duration;

/// Limit for something that is expected to happen.
pub(crate) const POSITIVE_WAIT: Duration = Duration::from_secs(60);

/// Limit for a whole isolated test process, including any build it runs. It
/// exceeds [`POSITIVE_WAIT`] so that a failed inner wait is reported first.
pub(crate) const CHILD_LIMIT: Duration = Duration::from_secs(180);

/// Ends the test process when the thread holding it panics. The app event loop
/// otherwise keeps running and the failure waits out [`CHILD_LIMIT`].
pub(crate) struct ExitOnPanic;

impl Drop for ExitOnPanic {
    fn drop(&mut self) {
        if std::thread::panicking() {
            std::process::exit(101);
        }
    }
}
