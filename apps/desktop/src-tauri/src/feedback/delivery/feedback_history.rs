use std::io;

use super::{Announcement, AnnouncementDetails, FeedbackDelivery, FeedbackState};
use crate::feedback_sequence::SharedCounter;

impl FeedbackDelivery {
    #[cfg(test)]
    pub(crate) fn remember(
        &self,
        message: String,
        details: Option<AnnouncementDetails>,
    ) -> io::Result<()> {
        self.lock()?
            .coordinator
            .remember_foreground(message, details)
    }

    /// Records a foreground announcement for the active document and sequence.
    ///
    /// # Errors
    ///
    /// Returns an error if state is unavailable, the document is stale, or
    /// the announcement is invalid.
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

    /// Returns the active feedback document identifier.
    ///
    /// # Errors
    ///
    /// Returns an error if feedback state is unavailable.
    pub fn sequence_document(&self) -> io::Result<u64> {
        Ok(self.lock()?.coordinator.document())
    }

    /// Advances the feedback document and removes its shared sequence.
    ///
    /// # Errors
    ///
    /// Returns an error if state is unavailable or the document sequence is exhausted.
    pub fn reset_sequence_document(&self) -> io::Result<()> {
        self.lock()?.coordinator.reset_document()
    }

    /// Installs a shared sequence counter for the active document.
    ///
    /// # Errors
    ///
    /// Returns an error if state is unavailable, the document is stale, or a
    /// shared counter is already installed.
    pub fn install_sequence(&self, document: u64, shared: SharedCounter) -> io::Result<()> {
        self.lock()?
            .coordinator
            .install_shared_sequence(document, shared)
    }

    /// Returns the latest announcement with current session naming.
    ///
    /// # Errors
    ///
    /// Returns an error if feedback or connection state is unavailable.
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
    pub(crate) fn repeat_latest(&self) -> io::Result<()> {
        let message = self.latest()?.map_or_else(
            || "No announcements yet.".into(),
            |announcement| announcement.message,
        );
        self.speak(message, None)
    }

    /// Repeats the latest announcement only if the document and sequence still match.
    ///
    /// Returns `false` without speaking if the supplied snapshot is stale.
    ///
    /// # Errors
    ///
    /// Returns an error if state is unavailable or speech cannot be requested.
    pub fn repeat_latest_if_current(&self, document: u64, sequence: u64) -> io::Result<bool> {
        let state = self.lock()?;
        if !state.coordinator.sequence_matches(document, sequence) {
            return Ok(false);
        }
        let message = self.render_latest(&state)?.map_or_else(
            || "No announcements yet.".into(),
            |announcement| announcement.message,
        );
        drop(state);
        self.speak(message, None)?;
        Ok(true)
    }

    /// Announces that the startup screen cannot repeat announcements.
    ///
    /// # Errors
    ///
    /// Returns an error if speech cannot be requested.
    pub fn repeat_on_startup(&self) -> io::Result<()> {
        self.speak(
            "Repeat is not available on the startup screen.".into(),
            None,
        )
    }

    /// Announces that history may be incomplete instead of repeating it.
    ///
    /// # Errors
    ///
    /// Returns an error if speech cannot be requested.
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
