use std::{
    io,
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread::{self, JoinHandle},
    time::Duration,
};

use crate::{
    control_frame::read_frame, control_message::BackendControl, control_pipe::ControlPipe,
};

pub enum ControlEvent {
    Message(BackendControl),
    Closed,
    Failed { error: io::Error, connected: bool },
}

pub struct ControlReader {
    receiver: Receiver<ControlEvent>,
    worker: JoinHandle<()>,
}

impl ControlReader {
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

    pub fn recv_timeout(&self, timeout: Duration) -> Result<ControlEvent, RecvTimeoutError> {
        self.receiver.recv_timeout(timeout)
    }

    /// Call after the child has exited and any pending accept has been interrupted.
    pub fn finish(self) -> io::Result<()> {
        drop(self.receiver);
        self.worker
            .join()
            .map_err(|_| io::Error::other("Native control reader failed"))
    }
}
