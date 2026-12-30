use std::{
    f32::consts::TAU,
    io,
    sync::{
        Arc,
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
};

use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_MEMORY, SND_NODEFAULT, SND_SYNC};

/// Identifies a built-in feedback sound.
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable"
)]
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum SoundCue {
    /// A message was submitted.
    Submission,
    /// Processing has started.
    Thinking,
    /// A tool started.
    ToolStart,
    /// A tool finished.
    ToolFinish,
    /// A tool was interrupted.
    ToolInterrupted,
    /// A message was queued.
    Queue,
    /// A response completed.
    Completion,
    /// A response stopped.
    Stop,
    /// An error occurred.
    Error,
    /// Input is requested.
    Input,
    /// Generation is in progress.
    Typing,
}

impl SoundCue {
    /// All built-in sound cues.
    pub const ALL: [Self; 11] = [
        Self::Submission,
        Self::Thinking,
        Self::ToolStart,
        Self::ToolFinish,
        Self::ToolInterrupted,
        Self::Queue,
        Self::Completion,
        Self::Stop,
        Self::Error,
        Self::Input,
        Self::Typing,
    ];

    /// Returns the theme filename associated with the cue.
    pub fn filename(self) -> &'static str {
        match self {
            Self::Submission => "submission.wav",
            Self::Thinking => "thinking.wav",
            Self::ToolStart => "tool-start.wav",
            Self::ToolFinish => "tool-finish.wav",
            Self::ToolInterrupted => "tool-interrupted.wav",
            Self::Queue => "queue.wav",
            Self::Completion => "completion.wav",
            Self::Stop => "stop.wav",
            Self::Error => "error.wav",
            Self::Input => "input.wav",
            Self::Typing => "generation.wav",
        }
    }

    /// Synthesizes the default wave for this cue.
    pub fn builtin(self) -> Arc<[u8]> {
        let rate = 22_050u16;
        let count: u16 = if self == Self::Typing { 1_323 } else { 2_646 };
        let frequency = match self {
            Self::Submission => 440.0,
            Self::Thinking => 523.25,
            Self::ToolStart => 587.33,
            Self::ToolFinish => 659.25,
            Self::ToolInterrupted => 466.16,
            Self::Queue => 698.46,
            Self::Completion => 783.99,
            Self::Stop => 392.0,
            Self::Error => 329.63,
            Self::Input => 880.0,
            Self::Typing => 0.0,
        };
        let data_len = u32::from(count) * 2;
        let mut wave = Vec::with_capacity(44 + usize::from(count) * 2);
        wave.extend_from_slice(b"RIFF");
        wave.extend_from_slice(&(36 + data_len).to_le_bytes());
        wave.extend_from_slice(b"WAVEfmt ");
        wave.extend_from_slice(&16u32.to_le_bytes());
        wave.extend_from_slice(&1u16.to_le_bytes());
        wave.extend_from_slice(&1u16.to_le_bytes());
        wave.extend_from_slice(&u32::from(rate).to_le_bytes());
        wave.extend_from_slice(&(u32::from(rate) * 2).to_le_bytes());
        wave.extend_from_slice(&2u16.to_le_bytes());
        wave.extend_from_slice(&16u16.to_le_bytes());
        wave.extend_from_slice(b"data");
        wave.extend_from_slice(&data_len.to_le_bytes());
        let mut noise = 0x1234_5678u32;
        for index in 0..count {
            let edge = f32::from(index.min(count - 1 - index));
            let envelope = (edge / 180.0).min(1.0);
            let sample = if self == Self::Typing {
                noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let bytes = noise.to_le_bytes();
                let noise_sample =
                    f32::from(i16::from_le_bytes([bytes[2], bytes[3]])) / f32::from(i16::MAX);
                noise_sample * (1.0 - f32::from(index) / f32::from(count)).powi(3)
            } else {
                (TAU * frequency * f32::from(index) / f32::from(rate)).sin()
            };
            let amplitude = if self == Self::Typing {
                3_500.0
            } else {
                7_000.0
            };
            #[expect(
                clippy::as_conversions,
                clippy::cast_possible_truncation,
                reason = "PCM synthesis intentionally truncates a bounded float to a 16-bit sample"
            )]
            let sample = (sample * envelope * amplitude) as i16;
            wave.extend_from_slice(&sample.to_le_bytes());
        }
        wave.into()
    }
}

type Report = Box<dyn FnOnce(Result<(), String>) + Send>;

enum Request {
    Play {
        wave: Arc<[u8]>,
        should_play: Box<dyn FnOnce() -> bool + Send>,
        report: Report,
    },
    Stop,
}

/// Owns the background worker that serializes sound playback.
pub struct SoundWorker {
    sender: Sender<Request>,
    worker: Option<JoinHandle<()>>,
}

impl std::fmt::Debug for SoundWorker {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SoundWorker")
            .finish_non_exhaustive()
    }
}

impl SoundWorker {
    /// Starts a sound playback worker.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker thread cannot be spawned.
    pub fn start() -> io::Result<Self> {
        Self::start_with(play)
    }

    pub(crate) fn start_with(
        deliver: impl FnMut(&[u8]) -> Result<(), String> + Send + 'static,
    ) -> io::Result<Self> {
        let (sender, receiver) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("goldfinch-sound".into())
            .spawn(move || run(receiver, deliver))?;
        Ok(Self {
            sender,
            worker: Some(worker),
        })
    }

    /// Queues a wave and reports its playback result to the supplied callback.
    pub fn play_with_report(
        &self,
        wave: Arc<[u8]>,
        report: impl FnOnce(Result<(), String>) + Send + 'static,
    ) {
        self.play_if_with_report(wave, || true, report);
    }

    pub(crate) fn play_if_with_report(
        &self,
        wave: Arc<[u8]>,
        should_play: impl FnOnce() -> bool + Send + 'static,
        report: impl FnOnce(Result<(), String>) + Send + 'static,
    ) {
        if let Err(mpsc::SendError(Request::Play { report, .. })) =
            self.sender.send(Request::Play {
                wave,
                should_play: Box::new(should_play),
                report: Box::new(report),
            })
        {
            report(Err("Sound worker is unavailable".into()));
        }
    }

    /// Stops and joins the sound worker.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker has stopped or its thread fails.
    ///
    /// # Panics
    ///
    /// Panics if the active worker unexpectedly lacks its thread handle.
    pub fn shutdown(mut self) -> io::Result<()> {
        self.sender
            .send(Request::Stop)
            .map_err(|_| io::Error::other("Sound worker stopped unexpectedly"))?;
        self.worker
            .take()
            .expect("active sound worker")
            .join()
            .map_err(|_| io::Error::other("Sound worker failed"))
    }
}

impl Drop for SoundWorker {
    fn drop(&mut self) {
        if self.worker.is_some() {
            let _ = self.sender.send(Request::Stop);
        }
    }
}

fn run(receiver: Receiver<Request>, mut deliver: impl FnMut(&[u8]) -> Result<(), String>) {
    for request in receiver {
        match request {
            Request::Play {
                wave,
                should_play,
                report,
            } => {
                if should_play() {
                    report(deliver(&wave));
                } else {
                    report(Ok(()));
                }
            }
            Request::Stop => break,
        }
    }
}

fn play(wave: &[u8]) -> Result<(), String> {
    crate::sound_wave::validate_wave(wave).map_err(|error| error.to_string())?;
    // SAFETY: The validated wave remains alive throughout synchronous playback.
    let result = unsafe {
        PlaySoundW(
            wave.as_ptr().cast(),
            std::ptr::null_mut(),
            SND_MEMORY | SND_NODEFAULT | SND_SYNC,
        )
    };
    if result == 0 {
        Err("Windows could not play the sound.".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_are_distinct_complete_wave_files() {
        let cues = [
            SoundCue::Submission,
            SoundCue::Thinking,
            SoundCue::ToolStart,
            SoundCue::ToolFinish,
            SoundCue::ToolInterrupted,
            SoundCue::Queue,
            SoundCue::Completion,
            SoundCue::Stop,
            SoundCue::Error,
            SoundCue::Input,
            SoundCue::Typing,
        ];
        let waves: Vec<_> = cues.iter().map(|cue| cue.builtin()).collect();
        for wave in &waves {
            assert_eq!(&wave[..4], b"RIFF");
            assert_eq!(&wave[8..12], b"WAVE");
            assert_eq!(
                u32::from_le_bytes(wave[4..8].try_into().unwrap()),
                u32::try_from(wave.len() - 8).expect("wave size must fit in u32")
            );
            assert_eq!(
                u32::from_le_bytes(wave[40..44].try_into().unwrap()),
                u32::try_from(wave.len() - 44).expect("wave data size must fit in u32")
            );
            assert!(wave[44..].iter().any(|byte| *byte != 0));
        }
        for (index, wave) in waves.iter().enumerate() {
            assert!(waves[..index].iter().all(|other| other != wave));
        }
    }

    #[test]
    fn generation_fallback_halves_the_original_pcm_samples() {
        let wave = SoundCue::Typing.builtin();
        let pcm = crate::sound_wave::parse_wave(&wave).unwrap();
        let count = u16::try_from(pcm.data.len() / 2).unwrap();
        let mut noise = 0x1234_5678u32;
        for (index, bytes) in (0..count).zip(pcm.data.as_chunks::<2>().0) {
            noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let noise_bytes = noise.to_le_bytes();
            let noise_sample = f32::from(i16::from_le_bytes([noise_bytes[2], noise_bytes[3]]))
                / f32::from(i16::MAX);
            let envelope = (f32::from(index.min(count - 1 - index)) / 180.0).min(1.0);
            #[expect(
                clippy::as_conversions,
                clippy::cast_possible_truncation,
                reason = "Reproduces the original bounded PCM synthesis."
            )]
            let original = (noise_sample
                * (1.0 - f32::from(index) / f32::from(count)).powi(3)
                * envelope
                * 7_000.0) as i16;
            let actual = i16::from_le_bytes([bytes[0], bytes[1]]);
            assert!(
                (i32::from(actual) * 2 - i32::from(original)).abs() <= 1,
                "sample {index}"
            );
        }
    }

    #[test]
    fn worker_preserves_order_and_reports_sound_failure() {
        let (sender, requests) = mpsc::channel();
        let (results, received) = mpsc::channel();
        let worker = thread::spawn(move || {
            run(requests, |wave| match wave {
                [1] => Ok(()),
                [2] => Err("device unavailable".into()),
                _ => panic!("unexpected sound"),
            });
        });
        for value in [1, 2] {
            let results = results.clone();
            sender
                .send(Request::Play {
                    wave: Arc::from([value]),
                    should_play: Box::new(|| true),
                    report: Box::new(move |result| results.send((value, result)).unwrap()),
                })
                .unwrap();
        }
        sender.send(Request::Stop).unwrap();
        assert_eq!(received.recv().unwrap(), (1, Ok(())));
        assert_eq!(
            received.recv().unwrap(),
            (2, Err("device unavailable".into()))
        );
        worker.join().unwrap();
    }

    #[test]
    fn unavailable_worker_reports_failure_to_the_completion_callback() {
        let (sender, requests) = mpsc::channel();
        drop(requests);
        let worker = SoundWorker {
            sender,
            worker: None,
        };
        let (sent, received) = mpsc::channel();
        worker.play_with_report(Arc::from([1]), move |result| sent.send(result).unwrap());
        assert_eq!(
            received.recv().unwrap(),
            Err("Sound worker is unavailable".into())
        );
    }
}
