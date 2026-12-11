use std::{io, sync::mpsc::Sender};

use crate::control_message::QuitState;

/// Requests an action from the backend supervisor.
#[derive(Debug)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable"
)]
pub enum RuntimeCommand {
    /// Begin a graceful shutdown.
    Shutdown,
    /// Force the backend to stop.
    ForceQuit,
    /// Ask whether the backend can quit.
    CheckQuit(Sender<io::Result<QuitState>>),
    /// Cancel a pending or prepared quit.
    CancelQuit(Sender<io::Result<()>>),
    /// Reserve a session for deletion.
    BeginDeletion {
        /// Identifies this request.
        id: String,
        /// Working directory that owns the session.
        cwd: String,
        /// Session file path.
        session_file: String,
        /// Session identifier.
        session_id: String,
        /// Optional existing deletion token.
        token: Option<String>,
        /// Receives the reserved deletion token or an error.
        reply: Sender<io::Result<String>>,
    },
    /// Release or finish a deletion whose caller no longer waits for it.
    AbandonDeletion {
        /// Identifies the original request.
        id: String,
        /// Whether deletion was confirmed.
        confirmed: bool,
    },
    /// Finish a reserved deletion.
    FinishDeletion {
        /// Reservation token.
        token: String,
        /// Whether the session was deleted.
        deleted: bool,
        /// Receives the completion result.
        reply: Sender<io::Result<()>>,
    },
}
