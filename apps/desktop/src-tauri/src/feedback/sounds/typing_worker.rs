use std::{
    io,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
};

use crate::typing_wave::TypingWave;

struct Request {
    revision: u64,
    wave: Option<Arc<[u8]>>,
    pause_ms: Option<u32>,
}

/// Background worker that coordinates generation-sound playback.
#[derive(Debug)]
pub struct TypingWorker {
    revision: Arc<AtomicU64>,
    sender: Sender<Request>,
}

/// A playback failure or the resolution of a previously reported failure.
#[derive(Debug, PartialEq, Eq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
pub enum TypingNotice {
    /// Playback failed with this message.
    Failed(String),
    /// A previously reported failure with this message was resolved.
    Resolved(String),
}

impl TypingWorker {
    /// Starts a worker and calls `report` when playback failure status changes.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker thread cannot be started.
    pub fn start(report: impl Fn(TypingNotice) + Send + 'static) -> io::Result<Self> {
        Self::start_with(TypingWave::start, TypingWave::stop, report)
    }

    pub(crate) fn start_with<T: 'static>(
        start: impl FnMut(&[u8], Option<u32>) -> Result<T, String> + Send + 'static,
        stop: impl FnMut(&mut T) -> Result<(), String> + Send + 'static,
        report: impl Fn(TypingNotice) + Send + 'static,
    ) -> io::Result<Self> {
        let revision = Arc::new(AtomicU64::new(0));
        let (sender, receiver) = mpsc::channel();
        let current = Arc::clone(&revision);
        thread::Builder::new()
            .name("goldfinch-typing-sound".into())
            .spawn(move || run(receiver, &current, start, stop, report))?;
        Ok(Self { revision, sender })
    }

    /// Requests playback of `wave`, or stops playback when it is absent.
    ///
    /// New requests supersede earlier requests that have not yet been applied.
    ///
    /// # Errors
    ///
    /// Returns an error if the revision is exhausted or the worker is unavailable.
    pub fn set(&self, wave: Option<Arc<[u8]>>, pause_ms: Option<u32>) -> io::Result<()> {
        let revision = self
            .revision
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |value| {
                value.checked_add(1)
            })
            .map_err(|_| io::Error::other("Generation sound revision exhausted"))?
            + 1;
        self.sender
            .send(Request {
                revision,
                wave,
                pause_ms,
            })
            .map_err(|_| io::Error::other("Generation sound worker is unavailable"))
    }
}

impl Drop for TypingWorker {
    fn drop(&mut self) {
        if let Err(error) = self.set(None, None) {
            log::error!("Cannot stop generation sound: {error}");
        }
    }
}

fn report_failure(previous: &mut Option<String>, message: String, report: &impl Fn(TypingNotice)) {
    if previous.as_deref() == Some(message.as_str()) {
        return;
    }
    if let Some(old) = previous.replace(message.clone()) {
        report(TypingNotice::Resolved(old));
    }
    report(TypingNotice::Failed(message));
}

fn clear_failure(previous: &mut Option<String>, report: &impl Fn(TypingNotice)) {
    if let Some(message) = previous.take() {
        report(TypingNotice::Resolved(message));
    }
}

fn stop_playback<T>(
    playing: &mut T,
    stop: &mut impl FnMut(&mut T) -> Result<(), String>,
    failure: &mut Option<String>,
    report: &impl Fn(TypingNotice),
) -> bool {
    if let Err(error) = stop(playing) {
        report_failure(
            failure,
            format!("Cannot stop generation sound: {error}"),
            report,
        );
        if let Err(error) = stop(playing) {
            report_failure(
                failure,
                format!("Cannot stop generation sound: {error}"),
                report,
            );
            return false;
        }
    }
    clear_failure(failure, report);
    true
}

fn run<T>(
    receiver: Receiver<Request>,
    revision: &AtomicU64,
    mut start: impl FnMut(&[u8], Option<u32>) -> Result<T, String>,
    mut stop: impl FnMut(&mut T) -> Result<(), String>,
    report: impl Fn(TypingNotice),
) {
    let mut active: Option<T> = None;
    let mut stop_failure = None;
    let mut play_failure = None;
    for request in receiver {
        if request.revision != revision.load(Ordering::SeqCst) {
            continue;
        }
        if let Some(mut playing) = active.take()
            && !stop_playback(&mut playing, &mut stop, &mut stop_failure, &report)
        {
            active = Some(playing);
            continue;
        }
        if let Some(wave) = request.wave {
            if request.revision != revision.load(Ordering::SeqCst) {
                continue;
            }
            match start(&wave, request.pause_ms) {
                Ok(mut playing) => {
                    clear_failure(&mut play_failure, &report);
                    if request.revision == revision.load(Ordering::SeqCst)
                        || !stop_playback(&mut playing, &mut stop, &mut stop_failure, &report)
                    {
                        active = Some(playing);
                    }
                }
                Err(error) => report_failure(
                    &mut play_failure,
                    format!("Cannot play generation sound: {error}"),
                    &report,
                ),
            }
        }
    }
    if let Some(mut playing) = active {
        stop_playback(&mut playing, &mut stop, &mut stop_failure, &report);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn retries_a_transient_stop_immediately() {
        let notices = std::cell::RefCell::new(Vec::new());
        let mut attempts = 0;
        let mut stop = |(): &mut ()| {
            attempts += 1;
            if attempts == 1 {
                Err("temporary failure".into())
            } else {
                Ok(())
            }
        };
        let mut failure = None;
        assert!(stop_playback(&mut (), &mut stop, &mut failure, &|notice| {
            notices.borrow_mut().push(notice);
        }));
        assert_eq!(attempts, 2);
        assert_eq!(failure, None);
        assert_eq!(
            notices.into_inner(),
            vec![
                TypingNotice::Failed("Cannot stop generation sound: temporary failure".into()),
                TypingNotice::Resolved("Cannot stop generation sound: temporary failure".into()),
            ]
        );
    }

    #[test]
    fn skips_superseded_work_and_stops_a_start_superseded_in_flight() {
        let (sender, requests) = mpsc::channel();
        let revision = Arc::new(AtomicU64::new(2));
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([1])),
                pause_ms: Some(0),
            })
            .unwrap();
        sender
            .send(Request {
                revision: 2,
                wave: Some(Arc::from([2])),
                pause_ms: Some(0),
            })
            .unwrap();
        let (started, observed) = mpsc::channel();
        let (release, released) = mpsc::channel();
        let (events, received) = mpsc::channel();
        let current = Arc::clone(&revision);
        let worker = thread::spawn(move || {
            let stopped = events.clone();
            run(
                requests,
                &current,
                move |wave, _| {
                    started.send(wave[0]).unwrap();
                    released.recv().unwrap();
                    Ok(wave[0])
                },
                move |playing| {
                    stopped.send(*playing).unwrap();
                    Ok(())
                },
                move |error| panic!("{error:?}"),
            );
        });
        assert_eq!(observed.recv().unwrap(), 2);
        revision.store(3, Ordering::SeqCst);
        sender
            .send(Request {
                revision: 3,
                wave: None,
                pause_ms: Some(0),
            })
            .unwrap();
        release.send(()).unwrap();
        assert_eq!(received.recv().unwrap(), 2);
        drop(sender);
        worker.join().unwrap();
        assert!(observed.try_recv().is_err());
        let extra = received.try_recv();
        assert!(extra.is_err(), "Unexpected event: {extra:?}");
    }

    #[test]
    fn stop_failure_is_reported_and_prevents_overlapping_playback() {
        let (sender, requests) = mpsc::channel();
        let revision = Arc::new(AtomicU64::new(1));
        let current = Arc::clone(&revision);
        let (events, received) = mpsc::channel();
        let worker = thread::spawn(move || {
            let started = events.clone();
            let stopped = events.clone();
            run(
                requests,
                &current,
                move |wave, _| {
                    started.send(format!("start {}", wave[0])).unwrap();
                    Ok(())
                },
                move |()| {
                    stopped.send("stop".into()).unwrap();
                    Err("device failed".into())
                },
                move |notice| match notice {
                    TypingNotice::Failed(message) => events.send(message).unwrap(),
                    TypingNotice::Resolved(message) => {
                        events.send(format!("resolved {message}")).unwrap();
                    }
                },
            );
        });
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([1])),
                pause_ms: Some(0),
            })
            .unwrap();
        assert_eq!(received.recv().unwrap(), "start 1");
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([2])),
                pause_ms: Some(0),
            })
            .unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        assert_eq!(
            received.recv().unwrap(),
            "Cannot stop generation sound: device failed"
        );
        assert_eq!(received.recv().unwrap(), "stop");
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([3])),
                pause_ms: Some(0),
            })
            .unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        assert_eq!(received.recv().unwrap(), "stop");
        drop(sender);
        worker.join().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        assert_eq!(received.recv().unwrap(), "stop");
        let extra = received.try_recv();
        assert!(extra.is_err(), "Unexpected event: {extra:?}");
    }

    #[test]
    fn retries_a_failed_stop_before_starting_later_playback() {
        let (sender, requests) = mpsc::channel();
        let revision = Arc::new(AtomicU64::new(1));
        let current = Arc::clone(&revision);
        let (events, received) = mpsc::channel();
        let worker = thread::spawn(move || {
            let started = events.clone();
            let stopped = events.clone();
            let mut failed_stops = 2;
            run(
                requests,
                &current,
                move |wave, _| {
                    started.send(format!("start {}", wave[0])).unwrap();
                    Ok(())
                },
                move |()| {
                    stopped.send("stop".into()).unwrap();
                    if failed_stops > 0 {
                        failed_stops -= 1;
                        Err("temporary failure".into())
                    } else {
                        Ok(())
                    }
                },
                move |notice| match notice {
                    TypingNotice::Failed(message) => events.send(message).unwrap(),
                    TypingNotice::Resolved(message) => {
                        events.send(format!("resolved {message}")).unwrap();
                    }
                },
            );
        });
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([1])),
                pause_ms: Some(0),
            })
            .unwrap();
        assert_eq!(received.recv().unwrap(), "start 1");
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([2])),
                pause_ms: Some(0),
            })
            .unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
        assert_eq!(
            received.recv().unwrap(),
            "Cannot stop generation sound: temporary failure"
        );
        assert_eq!(received.recv().unwrap(), "stop");
        sender
            .send(Request {
                revision: 1,
                wave: Some(Arc::from([3])),
                pause_ms: Some(0),
            })
            .unwrap();
        assert_eq!(
            received.recv_timeout(Duration::from_secs(1)).unwrap(),
            "stop"
        );
        assert_eq!(
            received.recv_timeout(Duration::from_secs(1)).unwrap(),
            "resolved Cannot stop generation sound: temporary failure"
        );
        assert_eq!(
            received.recv_timeout(Duration::from_secs(1)).unwrap(),
            "start 3"
        );
        drop(sender);
        worker.join().unwrap();
        assert_eq!(received.recv().unwrap(), "stop");
    }
}
