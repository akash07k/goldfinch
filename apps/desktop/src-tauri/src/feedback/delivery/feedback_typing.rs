use std::{
    io,
    sync::{Arc, Mutex, atomic::Ordering},
};

use super::{FeedbackDelivery, SoundCue, TypingWorker};
use crate::typing_wave::MAX_PAUSE_MS;
use crate::typing_worker::TypingNotice;
use crate::{control_message::FeedbackMute, startup_state::StartupState};

fn report_typing_notice(state: &Mutex<StartupState>, notice: TypingNotice) {
    match state.lock() {
        Ok(mut state) => match notice {
            TypingNotice::Failed(message) => {
                log::warn!("Generation sound failed");
                state.warn(message);
            }
            TypingNotice::Resolved(message) => state.clear_warning(&message),
        },
        Err(error) => log::error!("Cannot report generation sound status: {error}"),
    }
}

impl FeedbackDelivery {
    pub(crate) fn initialize_mute(&self, mute: FeedbackMute) -> io::Result<()> {
        let mut state = self.lock()?;
        let apply_sound = state.channel.is_none() || !state.frontend_mute.sound;
        let apply_progress = state.channel.is_none() || !state.frontend_mute.progress_speech;
        if apply_sound && mute.sound && !state.sound_muted {
            let next = self
                .sound_epoch
                .load(Ordering::SeqCst)
                .checked_add(1)
                .ok_or_else(|| io::Error::other("Sound revision is exhausted"))?;
            self.sound_epoch.store(next, Ordering::SeqCst);
        }
        if apply_progress && mute.progress_speech && !state.progress_speech_muted {
            let next = self
                .progress_speech_epoch
                .load(Ordering::SeqCst)
                .checked_add(1)
                .ok_or_else(|| io::Error::other("Progress speech revision is exhausted"))?;
            self.progress_speech_epoch.store(next, Ordering::SeqCst);
            state.coordinator.discard_offered_progress();
        }
        if apply_sound {
            state.sound_muted = mute.sound;
        }
        if apply_progress {
            state.progress_speech_muted = mute.progress_speech;
        }
        if apply_sound && mute.sound {
            self.stop_typing()?;
        }
        Ok(())
    }

    /// Mutes queued and future sounds and stops the generation sound.
    ///
    /// # Errors
    ///
    /// Returns an error if the connection is inactive or playback cannot be updated.
    #[expect(
        clippy::fn_params_excessive_bools,
        reason = "The frontend IPC carries the sound mute as one boolean."
    )]
    pub fn set_sound_muted(
        &self,
        connection: u64,
        muted: bool,
        foreground: impl FnOnce() -> io::Result<bool>,
    ) -> Result<(), String> {
        let mut state = self.lock().map_err(|error| error.to_string())?;
        if state.channel.as_ref().map(|(id, _)| *id) != Some(connection) {
            return Err("Feedback connection is no longer active.".into());
        }
        if muted && !state.sound_muted {
            let next = self
                .sound_epoch
                .load(Ordering::SeqCst)
                .checked_add(1)
                .ok_or_else(|| "Sound revision is exhausted.".to_string())?;
            self.sound_epoch.store(next, Ordering::SeqCst);
        }
        state.sound_muted = muted;
        state.frontend_mute.sound = true;
        if muted {
            self.stop_typing().map_err(|error| error.to_string())
        } else {
            self.update_typing(state.typing_theme.as_ref(), foreground)
        }
    }

    /// Mutes automatic progress speech without interrupting the screen reader.
    ///
    /// # Errors
    ///
    /// Returns an error if the frontend connection is inactive or the revision is exhausted.
    #[expect(
        clippy::fn_params_excessive_bools,
        reason = "The frontend IPC carries the progress-speech mute as one boolean."
    )]
    pub fn set_progress_speech_muted(&self, connection: u64, muted: bool) -> Result<(), String> {
        let mut state = self.lock().map_err(|error| error.to_string())?;
        if state.channel.as_ref().map(|(id, _)| *id) != Some(connection) {
            return Err("Feedback connection is no longer active.".into());
        }
        if muted && !state.progress_speech_muted {
            let next = self
                .progress_speech_epoch
                .load(Ordering::SeqCst)
                .checked_add(1)
                .ok_or_else(|| "Progress speech revision is exhausted.".to_string())?;
            self.progress_speech_epoch.store(next, Ordering::SeqCst);
            state.coordinator.discard_offered_progress();
        }
        state.progress_speech_muted = muted;
        state.frontend_mute.progress_speech = true;
        Ok(())
    }

    /// Applies a generation-sound intent from the active feedback connection.
    ///
    /// Older or repeated sequences are ignored.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid sequence or pause, an inactive connection,
    /// or a failure to update sound playback or determine window focus.
    pub fn typing(
        &self,
        connection: u64,
        sequence: u64,
        theme: Option<&str>,
        pause_ms: Option<u32>,
        foreground: impl FnOnce() -> io::Result<bool>,
    ) -> Result<(), String> {
        if sequence == 0 {
            return Err("Invalid generation sound sequence.".into());
        }
        if pause_ms.is_some_and(|pause| pause > MAX_PAUSE_MS) {
            return Err("Generation sound pause must be at most 20000 milliseconds.".into());
        }
        let mut state = self.lock().map_err(|error| error.to_string())?;
        if state.channel.as_ref().map(|(id, _)| *id) != Some(connection) {
            return Err("Feedback connection is no longer active.".into());
        }
        if sequence <= state.typing_sequence {
            return Ok(());
        }
        state.typing_sequence = sequence;
        state.typing_theme = theme.map(|name| (name.to_owned(), pause_ms));
        if state.sound_muted {
            self.stop_typing().map_err(|error| error.to_string())
        } else {
            self.update_typing(state.typing_theme.as_ref(), foreground)
        }
    }

    /// Restores the current generation-sound intent when the window gains focus.
    ///
    /// # Errors
    ///
    /// Returns an error if focus cannot be determined or playback cannot be updated.
    pub fn focus_gained(
        &self,
        foreground: impl FnOnce() -> io::Result<bool>,
    ) -> Result<(), String> {
        let state = self.lock().map_err(|error| error.to_string())?;
        if state.sound_muted {
            self.stop_typing().map_err(|error| error.to_string())
        } else {
            self.update_typing(state.typing_theme.as_ref(), foreground)
        }
    }

    fn update_typing(
        &self,
        intent: Option<&(String, Option<u32>)>,
        foreground: impl FnOnce() -> io::Result<bool>,
    ) -> Result<(), String> {
        let Some((theme, pause_ms)) = intent else {
            return self.stop_typing().map_err(|error| error.to_string());
        };
        match foreground() {
            Ok(true) => {}
            Ok(false) => return self.stop_typing().map_err(|error| error.to_string()),
            Err(error) => {
                self.stop_typing().map_err(|stop| stop.to_string())?;
                return Err(format!("Cannot determine foreground window: {error}"));
            }
        }
        let selected = self
            .themes
            .get()
            .ok_or_else(|| "Sound themes have not been initialized.".to_string())
            .and_then(|themes| themes.as_ref().map_err(Clone::clone))
            .and_then(|themes| themes.select(theme, SoundCue::Typing));
        let selection = match selected {
            Ok(selection) => selection,
            Err(error) => {
                self.stop_typing().map_err(|error| error.to_string())?;
                return Err(format!("Cannot play generation sound: {error}"));
            }
        };
        if let Some(warning) = selection.warning {
            self.report("sound-theme-fallback", warning);
        }
        let mut worker = self
            .typing
            .lock()
            .map_err(|_| "Generation sound worker is unavailable.".to_string())?;
        if worker.is_none() {
            let state = Arc::clone(&self.state);
            *worker = Some(
                TypingWorker::start(move |notice| report_typing_notice(&state, notice))
                    .map_err(|error| error.to_string())?,
            );
        }
        worker
            .as_ref()
            .expect("typing worker started")
            .set(Some(selection.wave), *pause_ms)
            .map_err(|error| error.to_string())
    }

    pub(super) fn stop_typing(&self) -> io::Result<()> {
        let worker = self
            .typing
            .lock()
            .map_err(|_| io::Error::other("Generation sound worker is unavailable"))?;
        if let Some(worker) = worker.as_ref() {
            worker.set(None, None)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Mutex, mpsc};

    use tauri::ipc::Channel;

    use super::*;
    use crate::{sound_themes::SoundThemes, startup_state::StartupState};

    #[test]
    fn clears_only_a_resolved_generation_sound_warning() {
        let state = Mutex::new(StartupState::default());
        {
            let mut current = state.lock().unwrap();
            current.begin().unwrap();
            current.ready("http://127.0.0.1:1234".into()).unwrap();
            current.warn("Another warning".into());
        }
        report_typing_notice(&state, TypingNotice::Failed("Cannot stop".into()));
        assert_eq!(
            state.lock().unwrap().snapshot().warnings,
            vec!["Another warning", "Cannot stop"]
        );
        assert!(
            state
                .lock()
                .unwrap()
                .snapshot()
                .message
                .unwrap()
                .contains("Cannot stop")
        );
        report_typing_notice(&state, TypingNotice::Resolved("Cannot stop".into()));
        assert_eq!(
            state.lock().unwrap().snapshot().message.as_deref(),
            Some("Another warning")
        );
        assert_eq!(
            state.lock().unwrap().snapshot().warnings,
            vec!["Another warning"]
        );
    }

    #[test]
    fn restores_current_intent_after_native_focus_changes() {
        let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
        assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
        let (sent, received) = mpsc::channel();
        let started = sent.clone();
        let stopped = sent;
        *delivery.typing.lock().unwrap() = Some(
            TypingWorker::start_with(
                move |_, pause| {
                    started.send(format!("start {pause:?}")).unwrap();
                    Ok(())
                },
                move |()| {
                    stopped.send("stop".into()).unwrap();
                    Ok(())
                },
                move |error| panic!("{error:?}"),
            )
            .unwrap(),
        );
        let connection: u64 = delivery
            .connect(Channel::new(|_| Ok(())))
            .unwrap()
            .parse()
            .unwrap();
        delivery
            .typing(connection, 1, Some(""), None, || Ok(true))
            .unwrap();
        assert_eq!(received.recv().unwrap(), "start None");
        delivery.focus_lost().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        delivery.focus_gained(|| Ok(true)).unwrap();
        assert_eq!(received.recv().unwrap(), "start None");
        delivery.focus_lost().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        delivery
            .typing(connection, 2, Some(""), Some(300), || Ok(true))
            .unwrap();
        assert_eq!(received.recv().unwrap(), "start Some(300)");
        assert!(
            delivery
                .typing(connection, 3, Some(""), Some(MAX_PAUSE_MS + 1), || Ok(true))
                .is_err()
        );
        delivery
            .typing(connection, 3, Some(""), Some(400), || Ok(true))
            .unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        assert_eq!(received.recv().unwrap(), "start Some(400)");
        delivery.focus_lost().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        delivery.focus_gained(|| Ok(true)).unwrap();
        assert_eq!(received.recv().unwrap(), "start Some(400)");
        delivery.focus_lost().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        delivery
            .typing(connection, 4, None, Some(0), || Ok(false))
            .unwrap();
        delivery
            .typing(connection, 3, Some(""), Some(0), || Ok(true))
            .unwrap();
        delivery.focus_gained(|| Ok(true)).unwrap();
        delivery
            .typing(connection, 5, Some(""), Some(500), || Ok(false))
            .unwrap();
        delivery.focus_gained(|| Ok(false)).unwrap();
        delivery.focus_gained(|| Ok(true)).unwrap();
        assert_eq!(received.recv().unwrap(), "start Some(500)");
        delivery.focus_lost().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        let next: u64 = delivery
            .connect(Channel::new(|_| Ok(())))
            .unwrap()
            .parse()
            .unwrap();
        assert!(
            delivery
                .typing(connection, 6, Some(""), Some(0), || Ok(true))
                .is_err()
        );
        delivery.focus_gained(|| Ok(true)).unwrap();
        delivery
            .typing(next, 1, Some(""), Some(0), || Ok(true))
            .unwrap();
        assert_eq!(received.recv().unwrap(), "start Some(0)");
        delivery.disconnect(next).unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        delivery.focus_gained(|| Ok(true)).unwrap();
        assert!(received.try_recv().is_err());
    }

    #[test]
    fn mute_stops_generation_and_unmute_restores_its_latest_intent() {
        let delivery = FeedbackDelivery::new(Arc::new(Mutex::new(StartupState::default())));
        assert!(delivery.themes.set(Ok(SoundThemes::default())).is_ok());
        let (sent, received) = mpsc::channel();
        let started = sent.clone();
        let stopped = sent;
        *delivery.typing.lock().unwrap() = Some(
            TypingWorker::start_with(
                move |_, pause| {
                    let _ = started.send(format!("start {pause:?}"));
                    Ok(())
                },
                move |()| {
                    let _ = stopped.send("stop".into());
                    Ok(())
                },
                move |error| panic!("{error:?}"),
            )
            .unwrap(),
        );
        let connection: u64 = delivery
            .connect(Channel::new(|_| Ok(())))
            .unwrap()
            .parse()
            .unwrap();
        delivery
            .typing(connection, 1, Some(""), Some(100), || Ok(true))
            .unwrap();
        assert_eq!(
            received
                .recv_timeout(crate::test_deadlines::POSITIVE_WAIT)
                .unwrap(),
            "start Some(100)"
        );
        delivery
            .set_sound_muted(connection, true, || Ok(true))
            .unwrap();
        assert_eq!(
            received
                .recv_timeout(crate::test_deadlines::POSITIVE_WAIT)
                .unwrap(),
            "stop"
        );
        delivery
            .typing(connection, 2, Some(""), Some(200), || Ok(true))
            .unwrap();
        delivery
            .set_sound_muted(connection, false, || Ok(true))
            .unwrap();
        assert_eq!(
            received
                .recv_timeout(crate::test_deadlines::POSITIVE_WAIT)
                .unwrap(),
            "start Some(200)"
        );
    }
}
