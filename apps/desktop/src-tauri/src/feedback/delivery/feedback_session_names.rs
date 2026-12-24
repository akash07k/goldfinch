use std::{collections::HashMap, io};

use super::{ConversationFeedback, Delivery, FeedbackDelivery};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ConnectionLocation {
    Local,
    Remote,
}

#[derive(Default)]
pub(super) struct SessionNames {
    generation: u64,
    names: HashMap<String, String>,
}

impl SessionNames {
    pub(super) fn generation(&self) -> u64 {
        self.generation
    }

    pub(super) fn render(
        &self,
        delivery: &Delivery,
        location: ConnectionLocation,
    ) -> ConversationFeedback {
        let mut feedback = delivery.feedback.clone();
        if let (Some(id), Some(original), Some(generation)) = (
            feedback.session_id.as_ref(),
            feedback.session_label.as_ref(),
            delivery.session_generation,
        ) {
            let prefix = format!("Session {original}: ");
            let name = if generation == self.generation {
                self.names.get(id).map(String::as_str)
            } else {
                None
            };
            if name.is_none() {
                feedback.foreground_message = None;
            }
            if let Some(remainder) = feedback.message.strip_prefix(&prefix) {
                feedback.message = match name {
                    Some(name) => format!("Session {name}: {remainder}"),
                    None => format!("Session unavailable: {remainder}"),
                };
            }
        }
        if location == ConnectionLocation::Remote {
            feedback.message = format!("Local: {}", feedback.message);
            feedback.foreground_message = None;
        }
        feedback
    }
}

impl FeedbackDelivery {
    pub(super) fn connection_location(&self) -> io::Result<ConnectionLocation> {
        self.remote_endpoint
            .lock()
            .map(|endpoint| match endpoint.as_ref() {
                Some(_) => ConnectionLocation::Remote,
                None => ConnectionLocation::Local,
            })
            .map_err(|_| io::Error::other("The desktop connection is unavailable"))
    }

    pub(super) fn render_delivery(&self, delivery: &Delivery) -> io::Result<ConversationFeedback> {
        let state = self.lock()?;
        Ok(state
            .session_names
            .render(delivery, self.connection_location()?))
    }

    /// Clears session names and advances the generation for subsequent feedback.
    ///
    /// # Errors
    ///
    /// Returns an error if the feedback state is unavailable or the generation is exhausted.
    pub fn reset_session_names(&self) -> io::Result<()> {
        let mut state = self.lock()?;
        state.session_names.generation = state
            .session_names
            .generation
            .checked_add(1)
            .ok_or_else(|| io::Error::other("Session name generation exhausted"))?;
        state.session_names.names.clear();
        Ok(())
    }

    /// Updates or removes the display name for a session in the current generation.
    ///
    /// # Errors
    ///
    /// Returns an error if the feedback state is unavailable.
    pub fn update_session_name(&self, session_id: String, name: Option<String>) -> io::Result<()> {
        let mut state = self.lock()?;
        if let Some(name) = name {
            state.session_names.names.insert(session_id, name);
        } else {
            state.session_names.names.remove(&session_id);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::startup_state::StartupState;

    #[test]
    fn updates_removals_and_reset_are_scoped_to_the_current_attempt() {
        let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
        delivery
            .update_session_name("one".into(), Some("First".into()))
            .unwrap();
        delivery
            .update_session_name("one".into(), Some("Renamed".into()))
            .unwrap();
        assert_eq!(
            delivery.lock().unwrap().session_names.names.get("one"),
            Some(&"Renamed".to_string())
        );
        delivery.update_session_name("one".into(), None).unwrap();
        assert!(delivery.lock().unwrap().session_names.names.is_empty());
        delivery
            .update_session_name("two".into(), Some("Other".into()))
            .unwrap();
        delivery.reset_session_names().unwrap();
        let state = delivery.lock().unwrap();
        assert!(state.session_names.names.is_empty());
        assert_eq!(state.session_names.generation, 1);
    }
}
