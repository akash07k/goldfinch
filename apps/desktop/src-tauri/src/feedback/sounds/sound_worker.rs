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

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum SoundCue {
    Submission,
    Thinking,
    ToolStart,
    ToolFinish,
    Queue,
    Completion,
    Stop,
    Error,
    Input,
    Typing,
}

impl SoundCue {
    pub const ALL: [Self; 10] = [
        Self::Submission,
        Self::Thinking,
        Self::ToolStart,
        Self::ToolFinish,
        Self::Queue,
        Self::Completion,
        Self::Stop,
        Self::Error,
        Self::Input,
        Self::Typing,
    ];

    pub fn filename(self) -> &'static str {
        match self {
            Self::Submission => "submission.wav",
            Self::Thinking => "thinking.wav",
            Self::ToolStart => "tool-start.wav",
            Self::ToolFinish => "tool-finish.wav",
            Self::Queue => "queue.wav",
            Self::Completion => "completion.wav",
            Self::Stop => "stop.wav",
            Self::Error => "error.wav",
            Self::Input => "input.wav",
            Self::Typing => "generation.wav",
        }
    }

    pub fn builtin(self) -> Arc<[u8]> {
        let rate = 22_050u32;
        let count = if self == Self::Typing { 1_323 } else { 2_646 };
        let frequency = match self {
            Self::Submission => 440.0,
            Self::Thinking => 523.25,
            Self::ToolStart => 587.33,
            Self::ToolFinish => 659.25,
            Self::Queue => 698.46,
            Self::Completion => 783.99,
            Self::Stop => 392.0,
            Self::Error => 329.63,
            Self::Input => 880.0,
            Self::Typing => 0.0,
        };
        let data_len = count as u32 * 2;
        let mut wave = Vec::with_capacity(44 + data_len as usize);
        wave.extend_from_slice(b"RIFF");
        wave.extend_from_slice(&(36 + data_len).to_le_bytes());
        wave.extend_from_slice(b"WAVEfmt ");
        wave.extend_from_slice(&16u32.to_le_bytes());
        wave.extend_from_slice(&1u16.to_le_bytes());
        wave.extend_from_slice(&1u16.to_le_bytes());
        wave.extend_from_slice(&rate.to_le_bytes());
        wave.extend_from_slice(&(rate * 2).to_le_bytes());
        wave.extend_from_slice(&2u16.to_le_bytes());
        wave.extend_from_slice(&16u16.to_le_bytes());
        wave.extend_from_slice(b"data");
        wave.extend_from_slice(&data_len.to_le_bytes());
        let mut noise = 0x1234_5678u32;
        for index in 0..count {
            let edge = index.min(count - 1 - index) as f32;
            let envelope = (edge / 180.0).min(1.0);
            let sample = if self == Self::Typing {
                noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let noise_sample = ((noise >> 16) as i16) as f32 / i16::MAX as f32;
                noise_sample * (1.0 - index as f32 / count as f32).powi(3)
            } else {
                (TAU * frequency * index as f32 / rate as f32).sin()
            };
            wave.extend_from_slice(&((sample * envelope * 7_000.0) as i16).to_le_bytes());
        }
        wave.into()
    }
}

type Report = Box<dyn FnOnce(Result<(), String>) + Send>;

enum Request {
    Play { wave: Arc<[u8]>, report: Report },
    Stop,
}

pub struct SoundWorker {
    sender: Sender<Request>,
    worker: Option<JoinHandle<()>>,
}

impl SoundWorker {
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

    pub fn play_with_report(
        &self,
        wave: Arc<[u8]>,
        report: impl FnOnce(Result<(), String>) + Send + 'static,
    ) {
        if let Err(mpsc::SendError(Request::Play { report, .. })) =
            self.sender.send(Request::Play {
                wave,
                report: Box::new(report),
            })
        {
            report(Err("Sound worker is unavailable".into()));
        }
    }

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
            Request::Play { wave, report } => report(deliver(&wave)),
            Request::Stop => break,
        }
    }
}

fn play(wave: &[u8]) -> Result<(), String> {
    crate::sound_wave::validate_wave(wave).map_err(|error| error.to_string())?;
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
                u32::from_le_bytes(wave[4..8].try_into().unwrap()) as usize,
                wave.len() - 8
            );
            assert_eq!(
                u32::from_le_bytes(wave[40..44].try_into().unwrap()) as usize,
                wave.len() - 44
            );
            assert!(wave[44..].iter().any(|byte| *byte != 0));
        }
        for (index, wave) in waves.iter().enumerate() {
            assert!(waves[..index].iter().all(|other| other != wave));
        }
    }

    #[test]
    fn worker_preserves_order_and_reports_sound_failure() {
        let (sender, receiver) = mpsc::channel();
        let (results, received) = mpsc::channel();
        let worker = thread::spawn(move || {
            run(receiver, |wave| match wave {
                [1] => Ok(()),
                [2] => Err("device unavailable".into()),
                _ => panic!("unexpected sound"),
            })
        });
        for value in [1, 2] {
            let results = results.clone();
            sender
                .send(Request::Play {
                    wave: Arc::from([value]),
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
        let (sender, receiver) = mpsc::channel();
        drop(receiver);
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
