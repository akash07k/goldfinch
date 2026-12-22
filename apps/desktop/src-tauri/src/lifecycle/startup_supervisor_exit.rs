use std::{io, process::ExitStatus, sync::Mutex};

use crate::{
    backend_attempt::BackendAttempt,
    control_message::BackendControl,
    startup_state::{StartupPhase, StartupState},
};

use super::support::{fail, lock, set_failure};

pub(super) fn control_error(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    notify_failure: &impl Fn(bool),
    error: io::Error,
) -> io::Result<()> {
    fail(
        state,
        format!("Backend control failed: {error}"),
        notify_failure,
    )?;
    if attempt.is_finished() {
        lock(state)?.finish();
        return Err(error);
    }
    attempt.stop_after_error();
    Ok(())
}

pub(super) fn failure(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    notify_failure: &impl Fn(bool),
    failure: BackendControl,
) -> io::Result<()> {
    match failure {
        BackendControl::StartupFailure { message, path, .. } => {
            let message = match path {
                Some(path) => format!("{message}\n{path}"),
                None => message,
            };
            fail(state, message, notify_failure)?;
        }
        BackendControl::BackendFailure { message } => {
            let mut current = lock(state)?;
            if current.snapshot().phase == StartupPhase::Ready {
                current.warn(message);
            } else {
                let stopping = set_failure(&mut current, message);
                drop(current);
                if stopping {
                    notify_failure(true);
                }
                attempt.stop_after_error();
            }
        }
        _ => {
            fail(
                state,
                "Invalid backend failure event".into(),
                notify_failure,
            )?;
            attempt.stop_after_error();
        }
    }
    Ok(())
}

pub(super) fn timed_out(
    state: &Mutex<StartupState>,
    notify_failure: &impl Fn(bool),
    termination_error: Option<io::Error>,
    handshake_stage: &'static str,
) -> io::Result<()> {
    let message = match termination_error {
        Some(error) => {
            format!("Backend startup timed out while {handshake_stage}. Cannot stop it: {error}")
        }
        None => {
            format!(
                "Backend startup timed out while {handshake_stage}. The process was forcibly stopped."
            )
        }
    };
    let prior = lock(state)?.snapshot();
    if prior.phase == StartupPhase::Error {
        if let Some(detail) = prior.message {
            fail(state, format!("{detail}\n{message}"), notify_failure)?;
        } else {
            fail(state, message, notify_failure)?;
        }
    } else {
        fail(state, message, notify_failure)?;
    }
    Ok(())
}

pub(super) struct Exit {
    pub status: ExitStatus,
    pub stderr_tail: Vec<u8>,
    pub forced: bool,
}

pub(super) fn exited(
    attempt: &BackendAttempt,
    state: &Mutex<StartupState>,
    notify_failure: &impl Fn(bool),
    last_phase: StartupPhase,
    exit: &Exit,
) -> io::Result<()> {
    let mut state = lock(state)?;
    let phase = state.snapshot().phase;
    let stopping = state.shutdown_can_finish();
    if !attempt.shutdown_requested() || (!attempt.force_quit_requested() && !exit.status.success())
    {
        log::error!(target: "goldfinch::backend",
            "Backend exited unexpectedly phase={last_phase:?} code={:?}", exit.status.code());
    }
    if phase != StartupPhase::Error
        && phase != StartupPhase::ShutdownError
        && !attempt.shutdown_requested()
    {
        let detail = String::from_utf8_lossy(&exit.stderr_tail);
        let detail = detail.trim();
        let status = exit.status;
        let message = if detail.is_empty() {
            format!("The backend exited unexpectedly ({status}).")
        } else {
            format!("The backend exited unexpectedly ({status}):\n{detail}")
        };
        state.fail(message);
    } else if attempt.shutdown_requested()
        && !attempt.force_quit_requested()
        && (exit.forced || !exit.status.success())
    {
        state.fail(format!(
            "Backend shutdown did not complete cleanly ({}).",
            exit.status
        ));
    }
    if stopping
        && (attempt.force_quit_requested()
            || (attempt.shutdown_requested() && exit.status.success() && !exit.forced))
    {
        state.finish_shutdown();
    } else {
        state.finish();
    }
    let failed_shutdown = stopping && state.snapshot().phase == StartupPhase::Error;
    drop(state);
    if failed_shutdown || phase == StartupPhase::Ready {
        notify_failure(failed_shutdown);
    }
    Ok(())
}
