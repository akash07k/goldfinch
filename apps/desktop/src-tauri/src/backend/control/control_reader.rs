use std::{
    io,
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread::{self, JoinHandle},
    time::Duration,
};

use crate::{
    control_frame::read_frame, control_message::BackendControl, control_pipe::ControlPipe,
};

/// A control message, stream closure, or reader failure.
#[derive(Debug)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing control event protocol is exhaustively matched by its consumers"
)]
pub enum ControlEvent {
    /// A valid message received from the backend.
    Message(BackendControl),
    /// The backend closed the control stream.
    Closed,
    /// Accepting the connection or reading a control message failed.
    Failed {
        /// Failure reported by the accept, read, or message parser operation.
        error: io::Error,
        /// Whether the backend connected before the failure.
        connected: bool,
    },
}

/// Background reader of control events from the backend.
#[derive(Debug)]
pub struct ControlReader {
    receiver: Receiver<ControlEvent>,
    worker: JoinHandle<()>,
}

impl ControlReader {
    /// Accepts the expected backend process and starts reading control events.
    pub fn start(pipe: ControlPipe, expected_pid: u32) -> Self {
        let (sender, receiver) = mpsc::sync_channel(32);
        let worker = thread::spawn(move || {
            let mut pipe = match pipe.accept(expected_pid) {
                Ok(pipe) => pipe,
                Err(error) => {
                    let _ = sender.send(ControlEvent::Failed {
                        error,
                        connected: false,
                    });
                    return;
                }
            };
            let result = (|| {
                loop {
                    match read_frame(&mut pipe) {
                        Ok(Some(frame)) => {
                            let message = BackendControl::parse(&frame)?;
                            if sender.send(ControlEvent::Message(message)).is_err() {
                                return Ok(());
                            }
                        }
                        Ok(None) => return Ok(()),
                        Err(error) => return Err(error),
                    }
                }
            })();
            let event = match result {
                Ok(()) => ControlEvent::Closed,
                Err(error) => ControlEvent::Failed {
                    error,
                    connected: true,
                },
            };
            let _ = sender.send(event);
        });
        Self { receiver, worker }
    }

    /// Waits at most `timeout` for the next control event.
    ///
    /// # Errors
    ///
    /// Returns an error if no event arrives in time or the reader disconnects.
    pub fn recv_timeout(&self, timeout: Duration) -> Result<ControlEvent, RecvTimeoutError> {
        self.receiver.recv_timeout(timeout)
    }

    /// Call after the child has exited and any pending accept has been interrupted.
    ///
    /// # Errors
    ///
    /// Returns an error if the reader thread panicked.
    pub fn finish(self) -> io::Result<()> {
        drop(self.receiver);
        self.worker
            .join()
            .map_err(|_| io::Error::other("Native control reader failed"))
    }
}
