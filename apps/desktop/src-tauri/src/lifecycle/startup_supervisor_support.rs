use std::io;
use std::sync::{Mutex, MutexGuard, mpsc::Sender};

use crate::control_message::QuitState;
use crate::startup_state::{StartupPhase, StartupState};

pub(super) enum PendingQuit {
    Checking {
        reply: Sender<io::Result<QuitState>>,
        cancel: Option<Sender<io::Result<()>>>,
    },
    Prepared,
    Canceling(Option<Sender<io::Result<()>>>),
}

pub(super) enum PendingDeletion {
    Beginning {
        id: String,
        reply: Option<Sender<io::Result<String>>>,
    },
    Active {
        id: String,
        token: String,
        cleanup_failed: bool,
    },
    Finishing {
        id: String,
        operation_id: String,
        token: String,
        confirmed: bool,
        reply: Option<Sender<io::Result<()>>>,
    },
}

pub(super) fn next_request_id(counter: &mut u64) -> String {
    *counter = counter.wrapping_add(1);
    counter.to_string()
}

pub(super) fn lock(state: &Mutex<StartupState>) -> io::Result<MutexGuard<'_, StartupState>> {
    state
        .lock()
        .map_err(|_| io::Error::other("Startup state is unavailable"))
}

pub(super) fn set_failure(state: &mut StartupState, message: String) -> bool {
    let phase = state.snapshot().phase;
    if matches!(phase, StartupPhase::Stopping | StartupPhase::ShutdownError) {
        state.shutdown_failed(format!(
            "{message}\nRetry Quit to wait longer, cancel Quit, or choose Force quit."
        ));
        phase == StartupPhase::Stopping
    } else {
        state.fail(message);
        false
    }
}

pub(super) fn fail(
    state: &Mutex<StartupState>,
    message: String,
    notify_failure: &impl Fn(bool),
) -> io::Result<()> {
    let mut state = lock(state)?;
    let was_ready = state.snapshot().phase == StartupPhase::Ready;
    let stopping = set_failure(&mut state, message);
    drop(state);
    if was_ready || stopping {
        notify_failure(stopping);
    }
    Ok(())
}
