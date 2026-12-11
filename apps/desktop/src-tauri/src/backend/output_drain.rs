use std::{
    collections::VecDeque,
    io::{self, Read},
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
};

const STARTUP_TAIL_LIMIT: usize = 16 * 1024;

#[derive(Debug)]
struct Tail {
    capturing: bool,
    bytes: VecDeque<u8>,
}

/// Workers that drain child output and retain a bounded startup stderr tail.
#[derive(Debug)]
pub struct OutputDrains {
    tail: Arc<Mutex<Tail>>,
    stdout: JoinHandle<io::Result<()>>,
    stderr: JoinHandle<io::Result<()>>,
}

impl OutputDrains {
    /// Starts draining stdout and stderr until their streams close.
    pub fn start(
        stdout: impl Read + Send + 'static,
        mut stderr: impl Read + Send + 'static,
    ) -> Self {
        let tail = Arc::new(Mutex::new(Tail {
            capturing: true,
            bytes: VecDeque::new(),
        }));
        let stdout = thread::spawn(move || {
            io::copy(&mut io::BufReader::new(stdout), &mut io::sink())?;
            Ok(())
        });
        let stderr_tail = Arc::clone(&tail);
        let stderr = thread::spawn(move || {
            let mut buffer = [0; 4096];
            loop {
                let count = match stderr.read(&mut buffer) {
                    Ok(count) => count,
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(error) => return Err(error),
                };
                if count == 0 {
                    return Ok(());
                }
                let mut tail = stderr_tail
                    .lock()
                    .map_err(|_| io::Error::other("Startup stderr capture failed"))?;
                if tail.capturing {
                    for byte in &buffer[..count] {
                        if tail.bytes.len() == STARTUP_TAIL_LIMIT {
                            tail.bytes.pop_front();
                        }
                        tail.bytes.push_back(*byte);
                    }
                }
            }
        });
        Self {
            tail,
            stdout,
            stderr,
        }
    }

    /// Stops capturing and clears the startup stderr tail.
    ///
    /// # Errors
    ///
    /// Returns an error if the capture state lock is poisoned.
    pub fn discard_startup_tail(&self) -> io::Result<()> {
        let mut tail = self
            .tail
            .lock()
            .map_err(|_| io::Error::other("Startup stderr capture failed"))?;
        tail.capturing = false;
        tail.bytes.clear();
        Ok(())
    }

    /// Waits for both drains and returns the captured startup stderr bytes.
    ///
    /// # Errors
    ///
    /// Returns an error if a worker fails or panics, or the capture lock is poisoned.
    pub fn finish(self) -> io::Result<Vec<u8>> {
        let stdout = self
            .stdout
            .join()
            .map_err(|_| io::Error::other("Stdout drain failed"));
        let stderr = self
            .stderr
            .join()
            .map_err(|_| io::Error::other("Stderr drain failed"));
        stdout??;
        stderr??;
        let tail = self
            .tail
            .lock()
            .map_err(|_| io::Error::other("Startup stderr capture failed"))?;
        Ok(tail.bytes.iter().copied().collect())
    }
}
