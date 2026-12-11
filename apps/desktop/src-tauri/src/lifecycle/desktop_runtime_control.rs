use std::{
    io,
    sync::{
        atomic::Ordering,
        mpsc::{self, RecvTimeoutError},
    },
};

use super::{DeletionReservation, DesktopRuntime, RuntimeCommand, SHUTDOWN_TIMEOUT};
use crate::control_message::QuitState;

impl DesktopRuntime {
    /// Requests the backend's current quit state.
    ///
    /// # Errors
    ///
    /// Returns an error if the request fails, disconnects, or times out.
    pub fn check_quit(&self) -> io::Result<QuitState> {
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::CheckQuit(reply))?;
        match result.recv_timeout(SHUTDOWN_TIMEOUT) {
            Ok(result) => result,
            Err(RecvTimeoutError::Disconnected) => {
                Err(io::Error::other("The backend Quit check was interrupted"))
            }
            Err(RecvTimeoutError::Timeout) => Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "The backend did not answer the Quit check.",
            )),
        }
    }

    /// Cancels a pending backend quit.
    ///
    /// # Errors
    ///
    /// Returns an error if cancellation cannot be sent or confirmed.
    pub fn cancel_quit(&self) -> io::Result<()> {
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::CancelQuit(reply))?;
        result.recv_timeout(SHUTDOWN_TIMEOUT).map_err(|error| {
            io::Error::other(format!("Cannot confirm Quit cancellation: {error}"))
        })?
    }

    /// Reserves a session for deletion.
    ///
    /// # Errors
    ///
    /// Returns an error if the reservation cannot be sent or confirmed.
    pub fn begin_session_deletion(
        &self,
        cwd: String,
        session_file: String,
        session_id: String,
        token: Option<String>,
    ) -> io::Result<DeletionReservation> {
        let id = format!(
            "delete-{}",
            self.deletion_id.fetch_add(1, Ordering::Relaxed)
        );
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::BeginDeletion {
            id: id.clone(),
            cwd,
            session_file,
            session_id,
            token,
            reply,
        })?;
        match result.recv_timeout(SHUTDOWN_TIMEOUT) {
            Ok(result) => result.map(|token| DeletionReservation { id, token }),
            Err(error) => {
                self.send_control(RuntimeCommand::AbandonDeletion {
                    id,
                    confirmed: false,
                })
                    .map_err(|release| io::Error::other(format!(
                        "Cannot prepare session deletion: {error}; cannot cancel the request: {release}"
                    )))?;
                Err(io::Error::other(format!(
                    "Cannot prepare session deletion: {error}. No file was deleted."
                )))
            }
        }
    }

    /// Completes a reserved session deletion.
    ///
    /// # Errors
    ///
    /// Returns an error if completion or cleanup cannot be confirmed.
    #[expect(
        clippy::fn_params_excessive_bools,
        reason = "The existing public API carries the caller's deletion outcome"
    )]
    pub fn finish_session_deletion(
        &self,
        reservation: DeletionReservation,
        deleted: bool,
    ) -> io::Result<()> {
        let (reply, result) = mpsc::channel();
        self.send_control(RuntimeCommand::FinishDeletion {
            token: reservation.token,
            deleted,
            reply,
        })?;
        let outcome = result
            .recv_timeout(SHUTDOWN_TIMEOUT)
            .map_err(|error| {
                io::Error::other(format!(
                    "Cannot confirm session deletion was released: {error}"
                ))
            })
            .and_then(|result| result);
        if let Err(outcome_error) = &outcome {
            self.send_control(RuntimeCommand::AbandonDeletion {
                id: reservation.id,
                confirmed: deleted,
            })
            .map_err(|error| {
                io::Error::other(format!(
                    "{outcome_error}; cannot cancel the reservation: {error}"
                ))
            })?;
        }
        outcome
    }

    fn send_control(&self, command: RuntimeCommand) -> io::Result<()> {
        self.shutdown
            .lock()
            .map_err(|_| io::Error::other("Shutdown control is unavailable"))?
            .as_ref()
            .ok_or_else(|| io::Error::other("No backend attempt is active"))?
            .send(command)
            .map_err(|error| io::Error::other(format!("Cannot send backend control: {error}")))
    }
}
