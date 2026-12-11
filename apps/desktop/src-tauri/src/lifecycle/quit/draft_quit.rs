use std::{
    io,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    time::Duration,
};

/// Attachment drafts associated with a session.
#[derive(Clone, Debug, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDraft {
    /// Session working directory.
    pub cwd: String,
    /// Session file containing the draft.
    pub session_file: String,
    /// Number of attachment drafts.
    pub count: u32,
}

/// Drafts reported by the frontend during quit preparation.
#[derive(Debug, PartialEq, Eq)]
pub struct DraftCheck {
    /// Attachment drafts associated with sessions.
    pub attachments: Vec<AttachmentDraft>,
    /// Number of local drafts, if reported.
    pub local_drafts: Option<u32>,
}

type Reply = (Option<String>, DraftCheck);

/// Coordinates a single pending frontend draft check.
#[derive(Debug, Default)]
pub struct DraftQuit {
    next: AtomicU64,
    pending: Mutex<Option<(String, Sender<Reply>)>>,
}

/// Pending draft check and its response channel.
#[derive(Debug)]
pub struct DraftQuitRequest {
    /// Identifier used to match the frontend response.
    pub id: String,
    reply: Receiver<Reply>,
}

impl DraftQuit {
    /// Starts a draft check and returns its request.
    ///
    /// # Errors
    ///
    /// Returns an error if another check is pending or the control lock is poisoned.
    pub fn begin(&self) -> io::Result<DraftQuitRequest> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| io::Error::other("Draft Quit control is unavailable"))?;
        if pending.is_some() {
            return Err(io::Error::other("A draft Quit check is already pending"));
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed).to_string();
        let (sender, reply) = mpsc::channel();
        *pending = Some((id.clone(), sender));
        Ok(DraftQuitRequest { id, reply })
    }

    /// Delivers the frontend's response to a matching pending request.
    ///
    /// # Errors
    ///
    /// Returns an error if the request is no longer active, its receiver has ended,
    /// or the control lock is poisoned.
    pub fn respond(
        &self,
        id: &str,
        error: Option<String>,
        attachments: Vec<AttachmentDraft>,
        local_drafts: Option<u32>,
    ) -> Result<(), String> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| "Draft Quit control is unavailable".to_owned())?;
        let Some((_, sender)) = pending.take_if(|(current, _)| current == id) else {
            return Err("The draft Quit request is no longer active.".into());
        };
        sender
            .send((
                error,
                DraftCheck {
                    attachments,
                    local_drafts,
                },
            ))
            .map_err(|_| "The draft Quit request has already ended.".into())
    }

    /// Cancels a pending request if its identifier matches.
    ///
    /// # Errors
    ///
    /// Returns an error if the control lock is poisoned.
    pub fn cancel(&self, id: &str) -> io::Result<()> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| io::Error::other("Draft Quit control is unavailable"))?;
        if pending.as_ref().is_some_and(|(current, _)| current == id) {
            pending.take();
        }
        Ok(())
    }

    /// Waits for the frontend response and clears the pending request.
    ///
    /// # Errors
    ///
    /// Returns an error on timeout, disconnection, frontend failure, or a poisoned control lock.
    pub fn wait(&self, request: &DraftQuitRequest, timeout: Duration) -> io::Result<DraftCheck> {
        let result = request.reply.recv_timeout(timeout);
        self.cancel(&request.id)?;
        match result {
            Ok((None, check)) => Ok(check),
            Ok((Some(error), _)) => Err(io::Error::other(error)),
            Err(RecvTimeoutError::Timeout) => Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "The editor did not confirm its draft was saved. Keep Goldfinch open and retry.",
            )),
            Err(RecvTimeoutError::Disconnected) => {
                Err(io::Error::other("The draft Quit check was interrupted"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_the_matching_reply_and_reports_save_failures() {
        let quit = DraftQuit::default();
        let request = quit.begin().unwrap();
        assert!(quit.begin().is_err());
        assert!(quit.respond("different", None, vec![], None).is_err());
        quit.respond(&request.id, Some("Disk unavailable".into()), vec![], None)
            .unwrap();
        assert!(
            quit.wait(&request, Duration::ZERO)
                .unwrap_err()
                .to_string()
                .contains("Disk unavailable")
        );
        let request = quit.begin().unwrap();
        let attachments = vec![AttachmentDraft {
            cwd: "C:\\project".into(),
            session_file: "C:\\session.jsonl".into(),
            count: 2,
        }];
        quit.respond(&request.id, None, attachments.clone(), Some(2))
            .unwrap();
        assert_eq!(
            quit.wait(&request, Duration::ZERO).unwrap(),
            DraftCheck {
                attachments,
                local_drafts: Some(2)
            }
        );
    }

    #[test]
    fn timed_out_replies_cannot_satisfy_a_later_request() {
        let quit = DraftQuit::default();
        let old = quit.begin().unwrap();
        assert!(quit.wait(&old, Duration::ZERO).is_err());
        let current = quit.begin().unwrap();
        assert!(quit.respond(&old.id, None, vec![], None).is_err());
        quit.respond(&current.id, None, vec![], None).unwrap();
        quit.wait(&current, Duration::ZERO).unwrap();
    }
}
