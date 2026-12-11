use std::io::{self, Read, Write};

/// Largest permitted control-frame payload in bytes.
pub const MAX_FRAME_SIZE: usize = 64 * 1024;

/// Reads one length-prefixed frame, or returns `None` when the stream closes.
///
/// # Errors
///
/// Returns an error for an invalid length, a truncated frame, or an I/O failure.
pub fn read_frame(reader: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    let mut length = [0; 4];
    loop {
        match reader.read(&mut length[..1]) {
            Ok(0) => return Ok(None),
            Ok(_) => break,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => return Ok(None),
            Err(error) => return Err(error),
        }
    }
    read_exact_frame(reader, &mut length[1..])?;
    let length = usize::try_from(u32::from_be_bytes(length))
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Invalid control frame length"))?;
    if length == 0 || length > MAX_FRAME_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid control frame length",
        ));
    }
    let mut payload = vec![0; length];
    read_exact_frame(reader, &mut payload)?;
    Ok(Some(payload))
}

fn read_exact_frame(reader: &mut impl Read, buffer: &mut [u8]) -> io::Result<()> {
    reader.read_exact(buffer).map_err(|error| {
        if error.kind() == io::ErrorKind::BrokenPipe {
            io::Error::new(io::ErrorKind::UnexpectedEof, "Truncated control frame")
        } else {
            error
        }
    })
}

/// Writes one frame with a four-byte big-endian length prefix.
///
/// # Errors
///
/// Returns an error if the payload length is invalid or writing the frame fails.
pub fn write_frame(writer: &mut impl Write, payload: &[u8]) -> io::Result<()> {
    if payload.is_empty() || payload.len() > MAX_FRAME_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid control frame length",
        ));
    }
    let length = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Invalid control frame length"))?;
    writer.write_all(&length.to_be_bytes())?;
    writer.write_all(payload)
}
