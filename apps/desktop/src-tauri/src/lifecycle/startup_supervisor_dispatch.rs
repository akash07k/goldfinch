use std::{
    io,
    ops::ControlFlow,
    sync::{Mutex, mpsc::Receiver},
};

use crate::{
    backend_attempt::BackendAttempt,
    startup_state::{StartupPhase, StartupState},
};

use super::{
    RuntimeCommand, deletion, quit,
    support::{Pending, fail, lock},
};

pub(super) fn poll(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    shutdown: &Receiver<RuntimeCommand>,
    pending: &mut Pending,
    notify_failure: &impl Fn(bool),
) -> io::Result<ControlFlow<()>> {
    if (attempt.can_force_quit() || attempt.shutdown_requested())
        && let Ok(command) = shutdown.try_recv()
    {
        return dispatch(attempt, state, pending, notify_failure, command);
    }
    Ok(ControlFlow::Continue(()))
}

pub(super) fn dispatch(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending: &mut Pending,
    notify_failure: &impl Fn(bool),
    command: RuntimeCommand,
) -> io::Result<ControlFlow<()>> {
    match command {
        RuntimeCommand::Shutdown => {
            let stopping = lock(state)?.snapshot().phase == StartupPhase::Stopping;
            if stopping
                && !attempt.shutdown_requested()
                && let Err(error) = attempt.request_shutdown()
            {
                fail(
                    state,
                    format!("Cannot request backend shutdown: {error}"),
                    notify_failure,
                )?;
                attempt.stop_after_error();
            }
        }
        RuntimeCommand::ForceQuit => {
            let stopping = lock(state)?.snapshot().phase == StartupPhase::Stopping;
            if stopping && let Err(error) = attempt.force_quit() {
                fail(
                    state,
                    format!("Cannot force quit the backend: {error}"),
                    notify_failure,
                )?;
            }
        }
        RuntimeCommand::CheckQuit(reply) => {
            quit::check(attempt, &mut pending.quit, pending.deletion.as_ref(), reply);
        }
        RuntimeCommand::CancelQuit(reply) => quit::cancel(attempt, &mut pending.quit, reply),
        RuntimeCommand::BeginDeletion {
            id,
            cwd,
            session_file,
            session_id,
            token,
            reply,
        } => deletion::begin(
            attempt,
            &mut pending.deletion,
            pending.quit.as_ref(),
            deletion::Begin {
                id,
                cwd,
                session_file,
                session_id,
                token,
                reply,
            },
        ),
        RuntimeCommand::AbandonDeletion { id, confirmed } => {
            return deletion::abandon(
                attempt,
                state,
                &mut pending.deletion,
                &mut pending.request_id,
                notify_failure,
                deletion::Abandon { id, confirmed },
            );
        }
        RuntimeCommand::FinishDeletion {
            token,
            deleted,
            reply,
        } => deletion::finish(
            attempt,
            &mut pending.deletion,
            &mut pending.request_id,
            deletion::Finish {
                token,
                deleted,
                reply,
            },
        ),
    }
    Ok(ControlFlow::Continue(()))
}
