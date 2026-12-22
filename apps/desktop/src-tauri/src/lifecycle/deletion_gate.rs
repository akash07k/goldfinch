use std::{
    io,
    sync::{Arc, Condvar, Mutex},
};

#[derive(Debug, Default)]
struct State {
    deleting: usize,
    quitting: bool,
    decision: Option<String>,
    navigating: bool,
}

/// Coordinates session deletion, navigation, and quit requests.
#[derive(Debug, Default)]
pub struct DeletionGate {
    state: Mutex<State>,
    changed: Condvar,
}

/// Keeps one deletion operation active until dropped.
#[derive(Debug)]
pub struct DeletionGuard(Arc<DeletionGate>);
/// Keeps a quit request active until dropped.
#[derive(Debug)]
pub struct QuitGuard(Arc<DeletionGate>);

impl DeletionGate {
    /// Starts a deletion if no deletion or quit request is active.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable or another operation is pending.
    pub fn begin_deletion(self: &Arc<Self>) -> io::Result<DeletionGuard> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        if state.deleting != 0 || state.quitting {
            return Err(io::Error::other(
                "Session deletion or Quit is already pending",
            ));
        }
        state.deleting = 1;
        Ok(DeletionGuard(Arc::clone(self)))
    }

    /// Reserves a deletion decision using the caller's identifier.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable, the identifier is empty,
    /// or deletion, quit, or navigation is already pending.
    pub fn begin_decision(&self, id: String) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        if state.deleting != 0 || state.quitting || state.navigating {
            return Err(io::Error::other(
                "Session deletion, Quit, or navigation is already pending",
            ));
        }
        if id.is_empty() {
            return Err(io::Error::other(
                "The deletion decision identifier is missing",
            ));
        }
        state.decision = Some(id);
        state.deleting = 1;
        Ok(())
    }

    /// Starts an operation tied to an active deletion decision.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable, the decision is no
    /// longer active, or the operation count is exhausted.
    pub fn decision_operation(self: &Arc<Self>, id: &str) -> io::Result<DeletionGuard> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        if state.decision.as_deref() != Some(id) {
            return Err(io::Error::other(
                "The deletion decision is no longer active",
            ));
        }
        state.deleting = state
            .deleting
            .checked_add(1)
            .ok_or_else(|| io::Error::other("Too many session deletion operations"))?;
        Ok(DeletionGuard(Arc::clone(self)))
    }

    /// Releases the identified decision while preserving any active operations.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable or the decision is no longer active.
    pub fn end_decision(&self, id: &str) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        if state.decision.as_deref() != Some(id) {
            return Err(io::Error::other(
                "The deletion decision is no longer active",
            ));
        }
        self.clear_decision(&mut state);
        Ok(())
    }

    /// Marks navigation as active and releases any pending deletion decision.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable.
    pub fn navigation_started(&self) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        state.navigating = true;
        self.clear_decision(&mut state);
        Ok(())
    }

    /// Marks navigation as finished.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable.
    pub fn navigation_finished(&self) -> io::Result<()> {
        self.state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?
            .navigating = false;
        Ok(())
    }

    fn clear_decision(&self, state: &mut State) {
        if state.decision.take().is_some() {
            state.deleting -= 1;
            if state.deleting == 0 {
                self.changed.notify_all();
            }
        }
    }

    /// Starts a quit request, returning `None` if one is already active.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable.
    pub fn begin_quit(self: &Arc<Self>) -> io::Result<Option<QuitGuard>> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        if state.quitting {
            return Ok(None);
        }
        state.quitting = true;
        Ok(Some(QuitGuard(Arc::clone(self))))
    }

    /// Reports whether a deletion decision or operation remains active.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable.
    pub fn is_deleting(&self) -> io::Result<bool> {
        Ok(self
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?
            .deleting
            != 0)
    }
}

impl QuitGuard {
    /// Waits until all active deletion decisions and operations have finished.
    ///
    /// # Errors
    ///
    /// Returns an error if coordination is unavailable.
    pub fn wait_for_deletion(&self) -> io::Result<()> {
        let mut state = self
            .0
            .state
            .lock()
            .map_err(|_| io::Error::other("Session deletion coordination is unavailable"))?;
        while state.deleting != 0 {
            state =
                self.0.changed.wait(state).map_err(|_| {
                    io::Error::other("Session deletion coordination is unavailable")
                })?;
        }
        Ok(())
    }
}

impl Drop for DeletionGuard {
    fn drop(&mut self) {
        match self.0.state.lock() {
            Ok(mut state) => {
                state.deleting -= 1;
                if state.deleting == 0 {
                    self.0.changed.notify_all();
                }
            }
            Err(_) => log::error!("Cannot release session deletion coordination"),
        }
    }
}

impl Drop for QuitGuard {
    fn drop(&mut self) {
        match self.0.state.lock() {
            Ok(mut state) => state.quitting = false,
            Err(_) => log::error!("Cannot release Quit coordination"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_deadlines::POSITIVE_WAIT;
    use std::{sync::mpsc, thread, time::Duration};

    #[test]
    fn quit_waits_for_deletion_and_blocks_new_deletions() {
        let gate = Arc::new(DeletionGate::default());
        let deletion = gate.begin_deletion().unwrap();
        assert!(gate.begin_deletion().is_err());
        let quit = gate.begin_quit().unwrap().unwrap();
        assert!(gate.begin_quit().unwrap().is_none());
        assert!(gate.begin_deletion().is_err());
        let (sender, receiver) = mpsc::channel();
        let worker = thread::spawn(move || {
            quit.wait_for_deletion().unwrap();
            sender.send(()).unwrap();
        });
        assert!(receiver.recv_timeout(Duration::from_millis(100)).is_err());
        drop(deletion);
        receiver.recv_timeout(POSITIVE_WAIT).unwrap();
        worker.join().unwrap();
        assert!(gate.begin_deletion().is_ok());
    }

    #[test]
    fn quit_claim_prevents_deletion_before_checks_begin() {
        let gate = Arc::new(DeletionGate::default());
        let quit = gate.begin_quit().unwrap().unwrap();
        quit.wait_for_deletion().unwrap();
        assert!(gate.begin_deletion().is_err());
        drop(quit);
        assert!(gate.begin_deletion().is_ok());
    }

    #[test]
    fn a_lost_begin_reply_can_be_released_with_the_callers_identifier() {
        let gate = Arc::new(DeletionGate::default());
        gate.begin_decision("known-id".into()).unwrap();
        let quit = gate.begin_quit().unwrap().unwrap();
        gate.end_decision("known-id").unwrap();
        quit.wait_for_deletion().unwrap();
        assert!(!gate.is_deleting().unwrap());
    }

    #[test]
    fn quit_waits_for_an_operation_extended_from_a_decision() {
        let gate = Arc::new(DeletionGate::default());
        let decision = "decision";
        gate.begin_decision(decision.into()).unwrap();
        assert!(gate.begin_decision("other".into()).is_err());
        assert!(gate.end_decision("other").is_err());
        assert!(gate.decision_operation("other").is_err());
        let quit = gate.begin_quit().unwrap().unwrap();
        assert!(gate.begin_decision("other".into()).is_err());
        let operation = gate.decision_operation(decision).unwrap();
        let (sender, receiver) = mpsc::channel();
        let worker = thread::spawn(move || {
            quit.wait_for_deletion().unwrap();
            sender.send(()).unwrap();
        });
        gate.end_decision(decision).unwrap();
        assert!(receiver.recv_timeout(Duration::from_millis(100)).is_err());
        assert!(gate.is_deleting().unwrap());
        drop(operation);
        receiver.recv_timeout(POSITIVE_WAIT).unwrap();
        worker.join().unwrap();
        assert!(!gate.is_deleting().unwrap());
    }

    #[test]
    fn navigation_releases_the_decision_but_not_its_active_operation() {
        let gate = Arc::new(DeletionGate::default());
        let decision = "decision";
        gate.begin_decision(decision.into()).unwrap();
        let operation = gate.decision_operation(decision).unwrap();
        gate.navigation_started().unwrap();
        assert!(gate.decision_operation(decision).is_err());
        assert!(gate.end_decision(decision).is_err());
        assert!(gate.begin_decision("next".into()).is_err());
        assert!(gate.is_deleting().unwrap());
        drop(operation);
        assert!(!gate.is_deleting().unwrap());
        assert!(gate.begin_decision("next".into()).is_err());
        gate.navigation_finished().unwrap();
        gate.begin_decision("next".into()).unwrap();
        assert!(gate.end_decision(decision).is_err());
        gate.end_decision("next").unwrap();
    }
}
