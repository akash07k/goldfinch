use std::io;

/// Validated PCM wave format and its borrowed sample bytes.
#[derive(Debug)]
pub struct PcmWave<'a> {
    /// Number of audio channels.
    pub channels: u16,
    /// Sample rate in hertz.
    pub sample_rate: u32,
    /// Bits per sample in each channel.
    pub bits_per_sample: u16,
    /// Interleaved PCM sample data.
    pub data: &'a [u8],
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid or unsupported WAV sound",
    )
}

fn u16_at(bytes: &[u8], offset: usize) -> io::Result<u16> {
    Ok(u16::from_le_bytes(
        bytes
            .get(offset..offset + 2)
            .ok_or_else(invalid)?
            .try_into()
            .map_err(|_| invalid())?,
    ))
}

fn u32_at(bytes: &[u8], offset: usize) -> io::Result<u32> {
    Ok(u32::from_le_bytes(
        bytes
            .get(offset..offset + 4)
            .ok_or_else(invalid)?
            .try_into()
            .map_err(|_| invalid())?,
    ))
}

/// Checks whether bytes contain a supported PCM WAV sound.
///
/// # Errors
///
/// Returns an error if the WAV structure or PCM format is invalid or unsupported.
pub fn validate_wave(bytes: &[u8]) -> io::Result<()> {
    parse_wave(bytes).map(|_| ())
}

/// Parses a supported PCM WAV sound, borrowing its sample data.
///
/// # Errors
///
/// Returns an error if the WAV structure or PCM format is invalid or unsupported.
pub fn parse_wave(bytes: &[u8]) -> io::Result<PcmWave<'_>> {
    if bytes.get(..4) != Some(b"RIFF")
        || bytes.get(8..12) != Some(b"WAVE")
        || usize::try_from(u32_at(bytes, 4)?).map_err(|_| invalid())?
            != bytes.len().checked_sub(8).ok_or_else(invalid)?
    {
        return Err(invalid());
    }

    let mut format = None;
    let mut data = None;
    let mut offset = 12usize;
    while offset < bytes.len() {
        let header = bytes.get(offset..offset + 8).ok_or_else(invalid)?;
        let size = usize::try_from(u32_at(header, 4)?).map_err(|_| invalid())?;
        let start = offset + 8;
        let end = start.checked_add(size).ok_or_else(invalid)?;
        let chunk = bytes.get(start..end).ok_or_else(invalid)?;
        match &header[..4] {
            b"fmt " => {
                if format.is_some() || size < 16 || u16_at(chunk, 0)? != 1 {
                    return Err(invalid());
                }
                let channels = u16_at(chunk, 2)?;
                let rate = u32_at(chunk, 4)?;
                let byte_rate = u32_at(chunk, 8)?;
                let alignment = u16_at(chunk, 12)?;
                let bits = u16_at(chunk, 14)?;
                if !(1..=2).contains(&channels)
                    || rate == 0
                    || !matches!(bits, 8 | 16)
                    || alignment != channels * (bits / 8)
                    || rate.checked_mul(u32::from(alignment)) != Some(byte_rate)
                {
                    return Err(invalid());
                }
                format = Some((usize::from(alignment), channels, rate, bits));
            }
            b"data" if data.is_some() => return Err(invalid()),
            b"data" => data = Some(chunk),
            _ => {}
        }
        offset = end.checked_add(size % 2).ok_or_else(invalid)?;
        if offset > bytes.len() {
            return Err(invalid());
        }
    }
    match (format, data) {
        (Some((alignment, channels, sample_rate, bits_per_sample)), Some(data))
            if !data.is_empty() && data.len() % alignment == 0 =>
        {
            Ok(PcmWave {
                channels,
                sample_rate,
                bits_per_sample,
                data,
            })
        }
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sound_worker::SoundCue;

    #[test]
    fn accepts_complete_pcm_wave_and_rejects_bad_chunks_and_formats() {
        let wave = SoundCue::Completion.builtin();
        assert!(validate_wave(&wave).is_ok());
        let mut bad = wave.to_vec();
        bad[4] ^= 1;
        assert!(validate_wave(&bad).is_err());
        let mut bad = wave.to_vec();
        bad[20] = 3;
        assert!(validate_wave(&bad).is_err());
        let mut bad = wave.to_vec();
        bad[40..44].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(validate_wave(&bad).is_err());
        let mut bad = wave.to_vec();
        bad[32] = 0;
        assert!(validate_wave(&bad).is_err());
        assert!(validate_wave(&wave[..wave.len() - 1]).is_err());
    }

    #[test]
    fn permits_padded_metadata_chunks() {
        let wave = SoundCue::Typing.builtin();
        let mut with_metadata = wave[..12].to_vec();
        with_metadata.extend_from_slice(b"LIST");
        with_metadata.extend_from_slice(&1u32.to_le_bytes());
        with_metadata.extend_from_slice(&[42, 0]);
        with_metadata.extend_from_slice(&wave[12..]);
        let size = u32::try_from(with_metadata.len() - 8).expect("wave size must fit in u32");
        with_metadata[4..8].copy_from_slice(&size.to_le_bytes());
        assert!(validate_wave(&with_metadata).is_ok());
        let parsed = parse_wave(&with_metadata).unwrap();
        assert_eq!(parsed.channels, 1);
        assert_eq!(parsed.sample_rate, 22_050);
        assert_eq!(parsed.bits_per_sample, 16);
        assert_eq!(parsed.data, &wave[44..]);
    }
}
