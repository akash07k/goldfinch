use std::{io, ops::ControlFlow, sync::Mutex};

use crate::{
    backend_attempt::BackendAttempt,
    startup_state::{StartupPhase, StartupState},
};

use super::{
    RuntimeCommand, deletion, quit,
    support::{PendingDeletion, PendingQuit, fail, lock},
};

pub(super) fn dispatch(
    attempt: &mut BackendAttempt,
    state: &Mutex<StartupState>,
    pending_quit: &mut Option<PendingQuit>,
    pending_deletion: &mut Option<PendingDeletion>,
    request_id: &mut u64,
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
            quit::check(attempt, pending_quit, pending_deletion.as_ref(), reply);
        }
        RuntimeCommand::CancelQuit(reply) => quit::cancel(attempt, pending_quit, reply),
        RuntimeCommand::BeginDeletion {
            id,
            cwd,
            session_file,
            session_id,
            token,
            reply,
        } => deletion::begin(
            attempt,
            pending_deletion,
            pending_quit.as_ref(),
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
                pending_deletion,
                request_id,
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
            pending_deletion,
            request_id,
            deletion::Finish {
                token,
                deleted,
                reply,
            },
        ),
    }
    Ok(ControlFlow::Continue(()))
}
