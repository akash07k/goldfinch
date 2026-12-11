use std::{mem, ptr};

use windows_sys::Win32::Media::Audio::{
    CALLBACK_NULL, HWAVEOUT, WAVE_MAPPER, WAVEFORMATEX, WAVEHDR, WHDR_BEGINLOOP, WHDR_ENDLOOP,
};

#[cfg(test)]
use tests::{
    waveOutClose, waveOutOpen, waveOutPrepareHeader, waveOutReset, waveOutUnprepareHeader,
    waveOutWrite,
};
#[cfg(not(test))]
use windows_sys::Win32::Media::Audio::{
    waveOutClose, waveOutOpen, waveOutPrepareHeader, waveOutReset, waveOutUnprepareHeader,
    waveOutWrite,
};

use crate::sound_wave::parse_wave;

const MAX_SILENCE_BYTES: u64 = 16 * 1024 * 1024;
pub(crate) const MAX_PAUSE_MS: u32 = 20_000;

fn header_size() -> Result<u32, String> {
    u32::try_from(mem::size_of::<WAVEHDR>())
        .map_err(|_| "Generation sound header is too large.".to_owned())
}

fn result(operation: &str, code: u32) -> Result<(), String> {
    if code == 0 {
        Ok(())
    } else {
        Err(format!("{operation} failed (Windows audio error {code})."))
    }
}

/// Owns the audio device and buffers used for looping generation sounds.
pub struct TypingWave {
    device: HWAVEOUT,
    header: Option<Box<WAVEHDR>>,
    data: Option<Vec<u8>>,
    prepared: bool,
    queued: bool,
}

impl std::fmt::Debug for TypingWave {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("TypingWave").finish_non_exhaustive()
    }
}

impl TypingWave {
    /// Opens and starts a looping wave with the requested pause or default cadence.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid audio, excessive silence, allocation, or device failures.
    ///
    /// # Panics
    ///
    /// Panics if the newly constructed playback unexpectedly lacks its header.
    pub fn start(wave: &[u8], pause_ms: Option<u32>) -> Result<Self, String> {
        if pause_ms.is_some_and(|pause| pause > MAX_PAUSE_MS) {
            return Err("Generation sound pause must be at most 20000 milliseconds.".into());
        }
        let pcm = parse_wave(wave).map_err(|error| error.to_string())?;
        let alignment = pcm.channels * (pcm.bits_per_sample / 8);
        let format = WAVEFORMATEX {
            wFormatTag: 1,
            nChannels: pcm.channels,
            nSamplesPerSec: pcm.sample_rate,
            nAvgBytesPerSec: pcm.sample_rate * u32::from(alignment),
            nBlockAlign: alignment,
            wBitsPerSample: pcm.bits_per_sample,
            cbSize: 0,
        };
        let frames = match pause_ms {
            Some(pause) => (u64::from(pcm.sample_rate) * u64::from(pause) + 500) / 1000,
            None => (u64::from(pcm.sample_rate) * 2).saturating_sub(
                u64::try_from(pcm.data.len() / usize::from(alignment))
                    .map_err(|_| "Generation sound is too large.")?,
            ),
        };
        let silence = frames * u64::from(alignment);
        if silence > MAX_SILENCE_BYTES {
            return Err("Generation sound pause requires too much audio memory.".into());
        }
        let silence = usize::try_from(silence).map_err(|_| "Generation sound is too large.")?;
        let size = pcm
            .data
            .len()
            .checked_add(silence)
            .ok_or("Generation sound is too large.")?;
        let length = u32::try_from(size).map_err(|_| "Generation sound is too large.")?;
        let header_size = header_size()?;
        let mut data = Vec::new();
        data.try_reserve_exact(size)
            .map_err(|error| format!("Cannot allocate generation sound: {error}"))?;
        data.extend_from_slice(pcm.data);
        data.resize(size, if pcm.bits_per_sample == 8 { 128 } else { 0 });
        let mut device = ptr::null_mut();
        // SAFETY: Device and format point to valid storage, and CALLBACK_NULL requires no callback.
        result("Opening the generation sound device", unsafe {
            waveOutOpen(
                &raw mut device,
                WAVE_MAPPER,
                &raw const format,
                0,
                0,
                CALLBACK_NULL,
            )
        })?;
        let header = Box::new(WAVEHDR {
            lpData: data.as_mut_ptr(),
            dwBufferLength: length,
            ..Default::default()
        });
        let mut playback = Self {
            device,
            header: Some(header),
            data: Some(data),
            prepared: false,
            queued: false,
        };
        let header = playback.header.as_mut().expect("typing sound header");
        // SAFETY: The device is open; the boxed header and its data remain owned by playback.
        result("Preparing the generation sound", unsafe {
            waveOutPrepareHeader(device, &raw mut **header, header_size)
        })?;
        playback.prepared = true;
        header.dwFlags |= WHDR_BEGINLOOP | WHDR_ENDLOOP;
        header.dwLoops = u32::MAX;
        // SAFETY: The prepared header and its data remain allocated until playback is released.
        result("Playing the generation sound", unsafe {
            waveOutWrite(device, &raw mut **header, header_size)
        })?;
        playback.queued = true;
        Ok(playback)
    }

    /// Stops playback and releases the prepared buffer and device.
    ///
    /// # Errors
    ///
    /// Returns an error if resetting, unpreparing, or closing the device fails.
    ///
    /// # Panics
    ///
    /// Panics if prepared playback unexpectedly lacks its header.
    pub fn stop(&mut self) -> Result<(), String> {
        if self.queued {
            // SAFETY: A queued buffer implies that this playback owns an open device.
            result("Stopping the generation sound", unsafe {
                waveOutReset(self.device)
            })?;
            self.queued = false;
        }
        if self.prepared {
            let header = self.header.as_mut().expect("typing sound header");
            let header_size = header_size()?;
            // SAFETY: The device remains open and the boxed header was prepared on it.
            result("Releasing the generation sound buffer", unsafe {
                waveOutUnprepareHeader(self.device, &raw mut **header, header_size)
            })?;
            self.prepared = false;
        }
        if !self.device.is_null() {
            // SAFETY: This playback owns the open device and has released its queued buffer.
            result("Closing the generation sound device", unsafe {
                waveOutClose(self.device)
            })?;
            self.device = ptr::null_mut();
        }
        Ok(())
    }
}

impl Drop for TypingWave {
    fn drop(&mut self) {
        if let Err(error) = self.stop() {
            log::error!("{error}");
            if self.prepared || self.queued {
                // The driver may still access the buffer if releasing it failed.
                mem::forget(self.header.take());
                mem::forget(self.data.take());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(non_snake_case, reason = "The fake functions mirror WinMM names")]

    use std::sync::Mutex;

    use super::*;
    use crate::sound_worker::SoundCue;
    use windows_sys::Win32::Media::Audio::WHDR_PREPARED;

    #[derive(Default)]
    struct Fake {
        calls: Vec<&'static str>,
        fail_once: Option<&'static str>,
    }

    static FAKE: Mutex<Fake> = Mutex::new(Fake {
        calls: Vec::new(),
        fail_once: None,
    });

    fn call(name: &'static str) -> u32 {
        let mut fake = FAKE.lock().unwrap();
        fake.calls.push(name);
        if fake.fail_once == Some(name) {
            fake.fail_once = None;
            1
        } else {
            0
        }
    }

    pub(super) unsafe fn waveOutOpen(
        device: *mut HWAVEOUT,
        _: u32,
        _: *const WAVEFORMATEX,
        _: usize,
        _: usize,
        _: u32,
    ) -> u32 {
        let code = call("open");
        if code == 0 {
            // SAFETY: The caller supplies writable device storage.
            unsafe { *device = ptr::without_provenance_mut(1) };
        }
        code
    }

    pub(super) unsafe fn waveOutPrepareHeader(_: HWAVEOUT, header: *mut WAVEHDR, _: u32) -> u32 {
        // SAFETY: The caller supplies a live wave header.
        let flags = unsafe { (*header).dwFlags };
        assert_eq!(flags, 0);
        let code = call("prepare");
        if code == 0 {
            // SAFETY: The caller supplies a live, writable wave header.
            unsafe { (*header).dwFlags |= WHDR_PREPARED };
        }
        code
    }

    pub(super) unsafe fn waveOutWrite(_: HWAVEOUT, header: *mut WAVEHDR, _: u32) -> u32 {
        // SAFETY: The caller supplies a live wave header.
        let flags = unsafe { (*header).dwFlags };
        assert_eq!(flags, WHDR_PREPARED | WHDR_BEGINLOOP | WHDR_ENDLOOP);
        // SAFETY: The caller supplies a live wave header.
        let loops = unsafe { (*header).dwLoops };
        assert_eq!(loops, u32::MAX);
        call("write")
    }

    pub(super) unsafe fn waveOutReset(_: HWAVEOUT) -> u32 {
        call("reset")
    }

    pub(super) unsafe fn waveOutUnprepareHeader(_: HWAVEOUT, _: *mut WAVEHDR, _: u32) -> u32 {
        call("unprepare")
    }

    pub(super) unsafe fn waveOutClose(_: HWAVEOUT) -> u32 {
        call("close")
    }

    fn check_default_cadence(wave: &[u8]) {
        let bundled = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "\\sounds\\finch\\generation.wav"
        ));
        for clip in [wave, bundled.as_slice()] {
            let pcm = parse_wave(clip).unwrap();
            let mut playback = TypingWave::start(clip, None).unwrap();
            let data = playback.data.as_deref().unwrap();
            let alignment = usize::from(pcm.channels * pcm.bits_per_sample / 8);
            assert_eq!(
                data.len(),
                usize::try_from(pcm.sample_rate).unwrap() * 2 * alignment
            );
            assert_eq!(&data[..pcm.data.len()], pcm.data);
            playback.stop().unwrap();
            mem::take(&mut FAKE.lock().unwrap().calls);
        }
    }

    #[test]
    fn owns_and_releases_the_audio_buffer_across_success_and_failures() {
        assert!(TypingWave::start(b"not a wave", Some(0)).is_err());
        assert_eq!(FAKE.lock().unwrap().calls, Vec::<&str>::new());
        let wave = SoundCue::Typing.builtin();
        {
            let mut playback = TypingWave::start(&wave, Some(0)).unwrap();
            assert_eq!(
                playback.data.as_deref().unwrap(),
                parse_wave(&wave).unwrap().data
            );
            playback.stop().unwrap();
        }
        assert_eq!(
            mem::take(&mut FAKE.lock().unwrap().calls),
            ["open", "prepare", "write", "reset", "unprepare", "close"]
        );
        check_default_cadence(&wave);
        {
            let mut playback = TypingWave::start(&wave, Some(200)).unwrap();
            let original = parse_wave(&wave).unwrap().data;
            let data = playback.data.as_deref().unwrap();
            assert_eq!(&data[..original.len()], original);
            assert_eq!(data.len() - original.len(), 4_410 * 2);
            assert!(data[original.len()..].iter().all(|sample| *sample == 0));
            playback.stop().unwrap();
        }
        mem::take(&mut FAKE.lock().unwrap().calls);
        {
            let mut eight_bit = wave.to_vec();
            eight_bit[28..32].copy_from_slice(&22_050u32.to_le_bytes());
            eight_bit[32..34].copy_from_slice(&1u16.to_le_bytes());
            eight_bit[34..36].copy_from_slice(&8u16.to_le_bytes());
            let original_len = parse_wave(&eight_bit).unwrap().data.len();
            let mut playback = TypingWave::start(&eight_bit, Some(200)).unwrap();
            let data = playback.data.as_deref().unwrap();
            assert_eq!(data.len() - original_len, 4_410);
            assert!(data[original_len..].iter().all(|sample| *sample == 128));
            playback.stop().unwrap();
        }
        mem::take(&mut FAKE.lock().unwrap().calls);
        let mut high_rate = wave.to_vec();
        high_rate[24..28].copy_from_slice(&1_000_000u32.to_le_bytes());
        high_rate[28..32].copy_from_slice(&2_000_000u32.to_le_bytes());
        assert!(TypingWave::start(&high_rate, Some(20_000)).is_err());
        assert!(TypingWave::start(&wave, Some(20_001)).is_err());
        assert_eq!(FAKE.lock().unwrap().calls, Vec::<&str>::new());
        FAKE.lock().unwrap().fail_once = Some("prepare");
        assert!(TypingWave::start(&wave, Some(0)).is_err());
        assert_eq!(
            mem::take(&mut FAKE.lock().unwrap().calls),
            ["open", "prepare", "close"]
        );
        FAKE.lock().unwrap().fail_once = Some("write");
        assert!(TypingWave::start(&wave, Some(0)).is_err());
        assert_eq!(
            mem::take(&mut FAKE.lock().unwrap().calls),
            ["open", "prepare", "write", "unprepare", "close"]
        );
        let mut playback = TypingWave::start(&wave, Some(0)).unwrap();
        FAKE.lock().unwrap().fail_once = Some("reset");
        assert!(playback.stop().is_err());
        drop(playback);
        assert_eq!(
            mem::take(&mut FAKE.lock().unwrap().calls),
            [
                "open",
                "prepare",
                "write",
                "reset",
                "reset",
                "unprepare",
                "close"
            ]
        );
        let mut playback = TypingWave::start(&wave, Some(0)).unwrap();
        FAKE.lock().unwrap().fail_once = Some("unprepare");
        assert!(playback.stop().is_err());
        drop(playback);
        assert_eq!(
            mem::take(&mut FAKE.lock().unwrap().calls),
            [
                "open",
                "prepare",
                "write",
                "reset",
                "unprepare",
                "unprepare",
                "close"
            ]
        );
    }
}
