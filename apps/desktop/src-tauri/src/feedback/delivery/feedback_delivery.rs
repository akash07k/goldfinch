use std::{
    io,
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};

use tauri::ipc::Channel;

use crate::{
    feedback_coordinator::{
        Acknowledgment, Announcement, AnnouncementDetails, Claim, ConversationFeedback, Delivery,
        FeedbackCoordinator, FeedbackKind, FeedbackOffer, Interrupted, Route, SoundOrder,
    },
    sound_themes::{SoundSelection, SoundThemes},
    sound_worker::{SoundCue, SoundWorker},
    speech_worker::SpeechWorker,
    startup_state::StartupState,
    typing_worker::TypingWorker,
};

#[path = "feedback_history.rs"]
mod history;
#[path = "feedback_provider.rs"]
mod provider;
#[cfg(test)]
#[path = "feedback_session_name_tests.rs"]
mod session_name_tests;
#[path = "feedback_session_names.rs"]
mod session_names;
#[cfg(test)]
#[path = "feedback_delivery_speech_tests.rs"]
mod speech_tests;
#[path = "feedback_typing.rs"]
mod typing;

/// Coordinates foreground feedback with native speech and sound workers.
pub struct FeedbackDelivery {
    feedback: Mutex<FeedbackState>,
    speech: Mutex<Option<SpeechWorker>>,
    provider_presented: Arc<Mutex<Option<(u64, String)>>>,
    sound: Mutex<Option<SoundWorker>>,
    typing: Mutex<Option<TypingWorker>>,
    themes: OnceLock<Result<SoundThemes, String>>,
    state: Arc<Mutex<StartupState>>,
    remote_endpoint: Arc<Mutex<Option<String>>>,
}

#[derive(Default)]
struct FeedbackState {
    coordinator: FeedbackCoordinator,
    channel: Option<(u64, Channel<FeedbackOffer>)>,
    typing_sequence: u64,
    typing_theme: Option<(String, Option<u32>)>,
    session_names: session_names::SessionNames,
}

impl std::fmt::Debug for FeedbackDelivery {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("FeedbackDelivery")
            .finish_non_exhaustive()
    }
}

impl FeedbackDelivery {
    #[cfg(test)]
    pub(crate) fn new(state: Arc<Mutex<StartupState>>) -> Self {
        Self::with_connection(state, Arc::new(Mutex::new(None)))
    }

    /// Creates a delivery service using the shared startup state and remote endpoint.
    pub fn with_connection(
        state: Arc<Mutex<StartupState>>,
        remote_endpoint: Arc<Mutex<Option<String>>>,
    ) -> Self {
        Self {
            feedback: Mutex::new(FeedbackState::default()),
            speech: Mutex::new(None),
            provider_presented: Arc::new(Mutex::new(None)),
            sound: Mutex::new(None),
            typing: Mutex::new(None),
            themes: OnceLock::new(),
            state,
            remote_endpoint,
        }
    }

    /// Discovers sound themes once, reporting any discovery failure.
    pub fn initialize_sounds(&self, data_root: &Path, bundled_sounds: &Path) {
        let themes = self.themes.get_or_init(|| {
            SoundThemes::discover(data_root, bundled_sounds)
                .map_err(|error| format!("Cannot discover sound themes: {error}"))
        });
        if let Err(error) = themes {
            self.report("sound-theme-discovery", error.clone());
        }
    }

    fn select_sound(&self, feedback: &ConversationFeedback) -> Result<SoundSelection, String> {
        let cue = match feedback.kind {
            FeedbackKind::Input => SoundCue::Input,
            FeedbackKind::Error => SoundCue::Error,
            FeedbackKind::Completion => SoundCue::Completion,
            FeedbackKind::Stopped => SoundCue::Stop,
            FeedbackKind::Thinking => SoundCue::Thinking,
            FeedbackKind::ToolStart => SoundCue::ToolStart,
            FeedbackKind::ToolFinish => SoundCue::ToolFinish,
            FeedbackKind::ToolInterrupted => SoundCue::ToolInterrupted,
            FeedbackKind::Submission => SoundCue::Submission,
            FeedbackKind::Queue => SoundCue::Queue,
        };
        self.themes
            .get()
            .ok_or_else(|| "Sound themes have not been initialized.".to_string())?
            .as_ref()
            .map_err(Clone::clone)?
            .select(&feedback.sound_theme, cue)
    }

    /// Connects a frontend, recovering feedback interrupted by a previous connection.
    ///
    /// # Errors
    ///
    /// Returns an error if coordinator access, typing shutdown, or connection setup fails.
    pub fn connect(&self, channel: Channel<FeedbackOffer>) -> io::Result<String> {
        let (connection, interrupted) = {
            let mut state = self.lock()?;
            self.stop_typing()?;
            let (connection, interrupted) = state.coordinator.connect_frontend()?;
            state.channel = Some((connection, channel));
            state.typing_sequence = 0;
            state.typing_theme = None;
            (connection, interrupted)
        };
        self.recover(interrupted);
        Ok(connection.to_string())
    }

    /// Checks whether the given frontend connection is active.
    ///
    /// # Errors
    ///
    /// Returns an error if the coordinator cannot be locked.
    pub fn connection_active(&self, connection: u64) -> io::Result<bool> {
        Ok(self
            .lock()?
            .channel
            .as_ref()
            .is_some_and(|(id, _)| *id == connection))
    }

    /// Disconnects a frontend and recovers its interrupted feedback.
    ///
    /// # Errors
    ///
    /// Returns an error if coordinator access, disconnection, or typing shutdown fails.
    pub fn disconnect(&self, connection: u64) -> io::Result<()> {
        let (interrupted, stopped) = {
            let mut state = self.lock()?;
            let interrupted = state.coordinator.disconnect_frontend(connection)?;
            state.channel = None;
            state.typing_theme = None;
            (interrupted, self.stop_typing())
        };
        self.recover(interrupted);
        stopped
    }

    /// Disconnects the current frontend, if any, and recovers interrupted feedback.
    ///
    /// # Errors
    ///
    /// Returns an error if coordinator access, disconnection, or typing shutdown fails.
    pub fn disconnect_current(&self) -> io::Result<()> {
        let (interrupted, stopped) = {
            let mut state = self.lock()?;
            let Some((connection, _)) = state.channel.as_ref() else {
                return Ok(());
            };
            let connection = *connection;
            let interrupted = state.coordinator.disconnect_frontend(connection)?;
            state.channel = None;
            state.typing_theme = None;
            (interrupted, self.stop_typing())
        };
        self.recover(interrupted);
        stopped
    }

    /// Stops typing feedback and recovers offers when the foreground is lost.
    ///
    /// # Errors
    ///
    /// Returns an error if coordinator access or typing shutdown fails.
    pub fn focus_lost(&self) -> io::Result<()> {
        let mut state = self.lock()?;
        let stopped = self.stop_typing();
        let deliveries = state.coordinator.foreground_lost();
        drop(state);
        self.recover(deliveries.into_iter().map(Interrupted::Native).collect());
        stopped
    }

    /// Claims an offered announcement for a frontend that remains in the foreground.
    ///
    /// # Errors
    ///
    /// Returns an error if coordinator access, foreground detection, or native delivery fails.
    pub fn claim(
        &self,
        connection: u64,
        id: u64,
        foreground: impl FnOnce() -> io::Result<bool>,
    ) -> io::Result<bool> {
        let claim = {
            let mut state = self.lock()?;
            state
                .coordinator
                .claim_frontend(connection, id, foreground()?)?
        };
        match claim {
            Claim::Granted => Ok(true),
            Claim::Unavailable => Ok(false),
            Claim::Native(delivery) => {
                self.speak_delivery(delivery)?;
                Ok(false)
            }
        }
    }

    /// Records a frontend delivery result and recovers undelivered feedback.
    ///
    /// # Errors
    ///
    /// Returns an error if the acknowledgment is invalid or feedback recovery fails.
    #[expect(
        clippy::fn_params_excessive_bools,
        reason = "The existing public API carries both frontend acknowledgment flags"
    )]
    pub fn acknowledge(
        &self,
        connection: u64,
        id: u64,
        delivered: bool,
        shortened: bool,
    ) -> io::Result<()> {
        let result = self
            .lock()?
            .coordinator
            .acknowledge_frontend(connection, id, delivered, shortened)?;
        match result {
            Acknowledgment::Delivered(delivery) => self.remember_provider_delivery(&delivery)?,
            Acknowledgment::Native(delivery) => self.speak_delivery(delivery)?,
        }
        Ok(())
    }

    /// Routes feedback to the foreground or native speech and optionally plays a sound.
    ///
    /// # Errors
    ///
    /// Returns an error if preparing or routing the feedback fails.
    ///
    /// # Panics
    ///
    /// Panics if a sound worker is absent after it was successfully started.
    pub fn deliver(
        self: &Arc<Self>,
        mut feedback: ConversationFeedback,
        foreground: impl Fn() -> io::Result<bool> + Send + 'static,
    ) -> io::Result<()> {
        if feedback.speech && feedback.foreground_message.is_some() {
            match foreground() {
                Ok(true) => {}
                Ok(false) => feedback.foreground_message = None,
                Err(error) => {
                    self.report(
                        "foreground-window",
                        format!("Cannot determine foreground window: {error}"),
                    );
                    feedback.foreground_message = None;
                }
            }
        }
        let mut state = self.lock()?;
        let generation = state.session_names.generation();
        let delivery = state.coordinator.prepare(feedback, Some(generation))?;
        drop(state);
        if !delivery.feedback.sound {
            return self.route_delivery(delivery, foreground);
        }
        let selection = match self.select_sound(&delivery.feedback) {
            Ok(selection) => selection,
            Err(error) => {
                self.report(
                    "sound-selection",
                    format!("Cannot play feedback sound: {error}"),
                );
                return self.route_delivery(delivery, foreground);
            }
        };
        if let Some(warning) = selection.warning {
            self.report("sound-theme-fallback", warning);
        }
        let mut sound = match self.sound.lock() {
            Ok(sound) => sound,
            Err(error) => {
                self.report(
                    "sound-worker-lock",
                    format!("Cannot access sound worker: {error}"),
                );
                return self.route_delivery(delivery, foreground);
            }
        };
        if sound.is_none() {
            match SoundWorker::start() {
                Ok(worker) => *sound = Some(worker),
                Err(error) => {
                    self.report(
                        "sound-worker-start",
                        format!("Cannot start sound worker: {error}"),
                    );
                    return self.route_delivery(delivery, foreground);
                }
            }
        }
        let worker = sound.as_ref().expect("sound worker started");
        let service = Arc::clone(self);
        if delivery.feedback.speech && delivery.feedback.sound_order == SoundOrder::SoundFirst {
            worker.play_with_report(selection.wave, move |result| {
                if let Err(error) = result {
                    service.report(
                        "sound-playback",
                        format!("Cannot play feedback sound: {error}"),
                    );
                }
                if let Err(error) = service.route_delivery(delivery, foreground) {
                    service.report(
                        "feedback-delivery",
                        format!("Cannot deliver feedback: {error}"),
                    );
                }
            });
            return Ok(());
        }
        worker.play_with_report(selection.wave, move |result| {
            if let Err(error) = result {
                service.report(
                    "sound-playback",
                    format!("Cannot play feedback sound: {error}"),
                );
            }
        });
        drop(sound);
        self.route_delivery(delivery, foreground)
    }

    fn route_delivery(
        &self,
        delivery: Delivery,
        foreground: impl FnOnce() -> io::Result<bool>,
    ) -> io::Result<()> {
        let mut state = self.lock()?;
        let foreground = if delivery.feedback.speech {
            match foreground() {
                Ok(foreground) => foreground,
                Err(error) => {
                    self.report(
                        "foreground-window",
                        format!("Cannot determine foreground window: {error}"),
                    );
                    false
                }
            }
        } else {
            false
        };
        let rendered = if foreground {
            Some(
                state
                    .session_names
                    .render(&delivery, self.connection_location()?),
            )
        } else {
            None
        };
        let route = state.coordinator.route(delivery, foreground.into());
        if let Route::Foreground(delivery) = &route {
            let feedback = rendered.expect("foreground delivery was rendered");
            let (connection, channel) = state.channel.as_ref().ok_or_else(|| {
                io::Error::other("Feedback channel is missing for the active connection")
            })?;
            let offer = FeedbackOffer {
                connection: connection.to_string(),
                id: delivery.id.to_string(),
                message: feedback.message,
                session_id: feedback.session_id,
                kind: feedback.kind,
                foreground_message: feedback.foreground_message,
            };
            if let Err(error) = channel.send(offer) {
                let connection = *connection;
                let interrupted = state.coordinator.disconnect_frontend(connection)?;
                state.channel = None;
                state.typing_theme = None;
                if let Err(error) = self.stop_typing() {
                    self.report(
                        "generation-sound-stop",
                        format!("Cannot stop generation sound: {error}"),
                    );
                }
                drop(state);
                self.recover(interrupted);
                return Err(io::Error::other(format!(
                    "Cannot send foreground feedback: {error}"
                )));
            }
        }
        drop(state);
        if let Route::Native(delivery) = route {
            self.speak_delivery(delivery)?;
        }
        Ok(())
    }

    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, FeedbackState>> {
        self.feedback
            .lock()
            .map_err(|_| io::Error::other("Feedback coordinator is unavailable"))
    }

    fn recover(&self, interrupted: Vec<Interrupted>) {
        for item in interrupted {
            match item {
                Interrupted::Native(delivery) => {
                    if let Err(error) = self.speak_delivery(delivery) {
                        self.report(
                            "native-speech-delivery",
                            format!("Cannot deliver native feedback: {error}"),
                        );
                    }
                }
                Interrupted::Uncertain(delivery) => self.report(
                    "feedback-delivery-uncertain",
                    format!(
                        "The delivery of feedback {} is uncertain; it was not repeated.",
                        delivery.id
                    ),
                ),
            }
        }
    }

    pub(crate) fn report(&self, classification: &'static str, message: String) {
        log::warn!("Native feedback warning: {classification}");
        match self.state.lock() {
            Ok(mut state) => state.warn(message),
            Err(error) => log::error!("Cannot report native speech status: {error}"),
        }
    }
}

#[cfg(test)]
#[path = "feedback_delivery_tests.rs"]
mod tests;
