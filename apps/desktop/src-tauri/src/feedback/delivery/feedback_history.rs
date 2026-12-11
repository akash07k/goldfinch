use super::*;
use crate::feedback_sequence::SharedCounter;

impl FeedbackDelivery {
    #[cfg(test)]
    pub fn remember(
        &self,
        message: String,
        details: Option<AnnouncementDetails>,
    ) -> io::Result<()> {
        self.lock()?
            .coordinator
            .remember_foreground(message, details)
    }

    pub fn remember_ordered(
        &self,
        document: u64,
        id: u64,
        message: String,
        details: Option<AnnouncementDetails>,
    ) -> io::Result<()> {
        self.lock()?
            .coordinator
            .remember_foreground_for_document(document, id, message, details)
    }

    pub fn sequence_document(&self) -> io::Result<u64> {
        Ok(self.lock()?.coordinator.document())
    }

    pub fn reset_sequence_document(&self) -> io::Result<()> {
        self.lock()?.coordinator.reset_document()
    }

    pub fn install_sequence(&self, document: u64, shared: SharedCounter) -> io::Result<()> {
        self.lock()?
            .coordinator
            .install_shared_sequence(document, shared)
    }

    pub fn latest(&self) -> io::Result<Option<Announcement>> {
        let state = self.lock()?;
        self.render_latest(&state)
    }

    fn render_latest(&self, state: &FeedbackState) -> io::Result<Option<Announcement>> {
        let mut latest = state.coordinator.latest().cloned();
        if let Some(announcement) = &mut latest
            && let Some(delivery) = &announcement.delivery
        {
            let rendered = state
                .session_names
                .render(delivery, self.connection_location()?);
            let shortened = rendered.foreground_message.as_ref() == Some(&announcement.message);
            if !shortened {
                announcement.message = rendered.message;
            }
        }
        Ok(latest)
    }

    #[cfg(test)]
    pub fn repeat_latest(&self) -> io::Result<()> {
        let message = self
            .latest()?
            .map(|announcement| announcement.message)
            .unwrap_or_else(|| "No announcements yet.".into());
        self.speak(message, None)
    }

    pub fn repeat_latest_if_current(&self, document: u64, sequence: u64) -> io::Result<bool> {
        let state = self.lock()?;
        if !state.coordinator.sequence_matches(document, sequence) {
            return Ok(false);
        }
        let message = self
            .render_latest(&state)?
            .map(|announcement| announcement.message)
            .unwrap_or_else(|| "No announcements yet.".into());
        drop(state);
        self.speak(message, None)?;
        Ok(true)
    }

    pub fn repeat_unavailable(&self) -> io::Result<()> {
        self.speak(
            "Cannot repeat: announcement history may be incomplete.".into(),
            None,
        )
    }
}

#[cfg(test)]
#[path = "feedback_history_tests.rs"]
mod tests;
