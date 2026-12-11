//! Tests for the backend control protocol's frame encoding.
use std::io::{self, Cursor, Read};

use app_lib::control_frame::{MAX_FRAME_SIZE, read_frame, write_frame};

struct Fragmented<R>(R);

impl<R: Read> Read for Fragmented<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let length = buffer.len().min(1);
        self.0.read(&mut buffer[..length])
    }
}

#[test]
fn reads_fragmented_and_concatenated_frames() {
    let mut bytes = Vec::new();
    write_frame(&mut bytes, br#"{"type":"ready"}"#).unwrap();
    write_frame(&mut bytes, br#"{"type":"shutdown"}"#).unwrap();
    let mut reader = Fragmented(Cursor::new(bytes));
    assert_eq!(
        read_frame(&mut reader).unwrap().unwrap(),
        br#"{"type":"ready"}"#
    );
    assert_eq!(
        read_frame(&mut reader).unwrap().unwrap(),
        br#"{"type":"shutdown"}"#
    );
    assert!(read_frame(&mut reader).unwrap().is_none());
}

#[test]
fn uses_big_endian_byte_length() {
    let mut bytes = Vec::new();
    write_frame(&mut bytes, "é".as_bytes()).unwrap();
    assert_eq!(bytes, [0, 0, 0, 2, 0xc3, 0xa9]);
}

#[test]
fn rejects_truncated_and_invalid_frames() {
    for bytes in [
        vec![0, 0],
        vec![0, 0, 0, 2, 1],
        vec![0, 0, 0, 0],
        u32::try_from(MAX_FRAME_SIZE + 1)
            .expect("maximum frame size must fit in u32")
            .to_be_bytes()
            .to_vec(),
        u32::MAX.to_be_bytes().to_vec(),
    ] {
        assert!(read_frame(&mut Cursor::new(bytes)).is_err());
    }

    assert!(write_frame(&mut Vec::new(), &[]).is_err());
    assert!(write_frame(&mut Vec::new(), &vec![0; MAX_FRAME_SIZE + 1]).is_err());
    let mut bytes = Vec::new();
    write_frame(&mut bytes, &vec![0; MAX_FRAME_SIZE]).unwrap();
    assert_eq!(
        read_frame(&mut Cursor::new(bytes)).unwrap().unwrap().len(),
        MAX_FRAME_SIZE
    );
}

#[test]
fn retries_interrupted_initial_reads() {
    struct Interrupt<R> {
        inner: R,
        interrupted: bool,
    }
    impl<R: Read> Read for Interrupt<R> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if !self.interrupted {
                self.interrupted = true;
                return Err(io::ErrorKind::Interrupted.into());
            }
            self.inner.read(buffer)
        }
    }

    let mut reader = Interrupt {
        inner: Cursor::new([0, 0, 0, 1, 42]),
        interrupted: false,
    };
    assert_eq!(read_frame(&mut reader).unwrap().unwrap(), [42]);
}

#[test]
fn distinguishes_a_closed_pipe_from_a_truncated_frame() {
    struct ClosingPipe(bool);
    impl Read for ClosingPipe {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if self.0 {
                self.0 = false;
                buffer[0] = 0;
                Ok(1)
            } else {
                Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"))
            }
        }
    }
    assert!(read_frame(&mut ClosingPipe(false)).unwrap().is_none());
    assert_eq!(
        read_frame(&mut ClosingPipe(true)).unwrap_err().kind(),
        io::ErrorKind::UnexpectedEof
    );
}
