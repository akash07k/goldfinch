use std::{
    io,
    sync::{Arc, Mutex, atomic::Ordering},
};

use super::{Delivery, FeedbackDelivery, SpeechWorker};
use crate::speech_worker::SpeechDelivery;

#[cfg(test)]
#[path = "feedback_provider_tests.rs"]
mod tests;

type Presented = Mutex<Option<(u64, String)>>;

fn record(presented: &Presented, delivery: Option<(u64, String)>) -> io::Result<()> {
    let Some((id, operation)) = delivery else {
        return Ok(());
    };
    let mut latest = presented
        .lock()
        .map_err(|_| io::Error::other("Provider feedback status is unavailable"))?;
    if latest.as_ref().is_none_or(|(previous, _)| id > *previous) {
        *latest = Some((id, operation));
    }
    Ok(())
}

impl FeedbackDelivery {
    /// Reports whether feedback for the operation has been presented.
    ///
    /// # Errors
    ///
    /// Returns an error if the provider feedback state lock is poisoned.
    pub fn provider_presented(&self, operation: &str) -> io::Result<bool> {
        Ok(self
            .provider_presented
            .lock()
            .map_err(|_| io::Error::other("Provider feedback status is unavailable"))?
            .as_ref()
            .is_some_and(|(_, id)| id == operation))
    }

    pub(super) fn remember_provider_delivery(&self, delivery: &Delivery) -> io::Result<()> {
        record(
            &self.provider_presented,
            delivery
                .feedback
                .operation_id
                .as_ref()
                .map(|operation| (delivery.id, operation.clone())),
        )
    }

    pub(super) fn speak_delivery(&self, delivery: Delivery) -> io::Result<()> {
        let message = self.render_delivery(&delivery)?.message;
        let progress =
            delivery.feedback.kind == crate::feedback_coordinator::FeedbackKind::Thinking;
        let state = self.lock()?;
        if progress
            && (state.progress_speech_muted
                || delivery.progress_speech_epoch
                    != self.progress_speech_epoch.load(Ordering::SeqCst))
        {
            return Ok(());
        }
        let provider = delivery
            .feedback
            .operation_id
            .map(|operation| (delivery.id, operation));
        let epoch = progress.then_some(delivery.progress_speech_epoch);
        self.speak_guarded(message, provider, epoch)
    }

    pub(super) fn speak(&self, message: String, provider: Option<(u64, String)>) -> io::Result<()> {
        self.speak_guarded(message, provider, None)
    }

    fn speak_guarded(
        &self,
        message: String,
        provider: Option<(u64, String)>,
        progress_epoch: Option<u64>,
    ) -> io::Result<()> {
        let mut worker = self
            .speech
            .lock()
            .map_err(|_| io::Error::other("Native speech is unavailable"))?;
        if worker.is_none() {
            *worker = Some(SpeechWorker::start()?);
        }
        let state = Arc::clone(&self.state);
        let presented = Arc::clone(&self.provider_presented);
        let current_epoch = Arc::clone(&self.progress_speech_epoch);
        worker
            .as_ref()
            .expect("speech worker started")
            .speak_if_with_report(
                message,
                move || {
                    progress_epoch.is_none_or(|epoch| current_epoch.load(Ordering::SeqCst) == epoch)
                },
                move |result| {
                    let message = match result {
                        Ok(SpeechDelivery::Delivered { .. }) => {
                            if let Err(error) = record(&presented, provider) {
                                let message =
                                    format!("Cannot record provider feedback delivery: {error}");
                                log::error!("{message}");
                                match state.lock() {
                                    Ok(mut state) => state.warn(message),
                                    Err(error) => {
                                        log::error!("Cannot report native speech status: {error}");
                                    }
                                }
                                return;
                            }
                            match state.lock() {
                                Ok(mut state) => state.clear_native_speech_warnings(),
                                Err(error) => {
                                    log::error!("Cannot update native speech status: {error}");
                                }
                            }
                            return;
                        }
                        Ok(SpeechDelivery::NoReader) => {
                            "No supported screen reader is available.".into()
                        }
                        Err(error) => format!("Native speech failed: {error}"),
                    };
                    log::warn!("{message}");
                    match state.lock() {
                        Ok(mut state) => state.warn(message),
                        Err(error) => log::error!("Cannot report native speech status: {error}"),
                    }
                },
            )
    }
}
