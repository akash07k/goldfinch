use std::{
    env, fmt, io,
    sync::mpsc::{self, Receiver, Sender},
    thread::{self, JoinHandle},
};

use prismer::{BackendId, Features, Prism};
use windows::{
    Win32::{
        Foundation::{FreeLibrary, HMODULE},
        System::{
            Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
            LibraryLoader::{GetModuleHandleW, LoadLibraryW},
        },
    },
    core::{HSTRING, w},
};

/// Outcome of an attempt to deliver native screen-reader speech.
#[derive(Debug, PartialEq, Eq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
pub enum SpeechDelivery {
    /// A screen reader accepted the speech request.
    Delivered {
        /// Name of the selected reader.
        reader: String,
    },
    /// No supported screen reader is available.
    NoReader,
}

/// Speech delivery outcome or a description of the failure.
pub type SpeechResult = Result<SpeechDelivery, String>;

enum Request {
    Speak {
        text: String,
        should_speak: Box<dyn FnOnce() -> bool + Send>,
        reply: Box<dyn FnOnce(SpeechResult) + Send>,
    },
    Stop,
}

/// Owns the thread that serializes native screen-reader requests.
pub struct SpeechWorker {
    sender: Sender<Request>,
    worker: Option<JoinHandle<()>>,
}

impl fmt::Debug for SpeechWorker {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SpeechWorker")
            .finish_non_exhaustive()
    }
}

impl SpeechWorker {
    #[cfg(test)]
    pub(crate) fn start_for_test(
        deliver: impl FnMut(&str) -> SpeechResult + Send + 'static,
    ) -> io::Result<Self> {
        let (sender, receiver) = mpsc::channel();
        let worker = thread::Builder::new().spawn(move || run(receiver, deliver))?;
        Ok(Self {
            sender,
            worker: Some(worker),
        })
    }

    /// Starts the native speech thread.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker thread cannot be created.
    pub fn start() -> io::Result<Self> {
        let (sender, receiver) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("goldfinch-speech".into())
            .spawn(move || {
                // SAFETY: The reserved argument is null, and COM is initialized on this worker thread.
                let apartment = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() };
                let mut libraries = ReaderLibraries::default();
                let prism = apartment
                    .as_ref()
                    .map_err(|error| format!("Cannot initialize COM: {error}"))
                    .and_then(|()| load_prism())
                    .and_then(|()| {
                        Prism::new().map_err(|error| format!("Cannot initialize Prism: {error}"))
                    });
                {
                    let mut active = None;
                    run(receiver, |text| match &prism {
                        Ok(prism) => speak(prism, &mut libraries, &mut active, text),
                        Err(error) => Err(error.clone()),
                    });
                }
                drop(prism);
                drop(libraries);
                if apartment.is_ok() {
                    // SAFETY: This balances the successful initialization on this same thread,
                    // after the reader backends and Prism have been dropped.
                    unsafe { CoUninitialize() };
                }
            })?;
        Ok(Self {
            sender,
            worker: Some(worker),
        })
    }

    /// Queues speech and returns a receiver for its delivery outcome.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker is no longer available.
    pub fn speak(&self, text: String) -> io::Result<Receiver<SpeechResult>> {
        let (reply, result) = mpsc::channel();
        self.speak_with_report(text, move |outcome| {
            let _ = reply.send(outcome);
        })?;
        Ok(result)
    }

    /// Queues speech and invokes `report` on the worker with its outcome.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker is no longer available.
    pub fn speak_with_report(
        &self,
        text: String,
        report: impl FnOnce(SpeechResult) + Send + 'static,
    ) -> io::Result<()> {
        self.speak_if_with_report(text, || true, report)
    }

    pub(crate) fn speak_if_with_report(
        &self,
        text: String,
        should_speak: impl FnOnce() -> bool + Send + 'static,
        report: impl FnOnce(SpeechResult) + Send + 'static,
    ) -> io::Result<()> {
        self.sender
            .send(Request::Speak {
                text,
                should_speak: Box::new(should_speak),
                reply: Box::new(report),
            })
            .map_err(|_| io::Error::other("Native speech worker is unavailable"))
    }

    /// Stops the worker and waits for its thread to exit.
    ///
    /// # Errors
    ///
    /// Returns an error if the worker stopped unexpectedly or its thread panicked.
    ///
    /// # Panics
    ///
    /// Panics if the worker thread handle is missing, violating the worker invariant.
    pub fn shutdown(mut self) -> io::Result<()> {
        self.sender
            .send(Request::Stop)
            .map_err(|_| io::Error::other("Native speech worker stopped unexpectedly"))?;
        self.worker
            .take()
            .expect("active speech worker")
            .join()
            .map_err(|_| io::Error::other("Native speech worker failed"))
    }
}

impl Drop for SpeechWorker {
    fn drop(&mut self) {
        if self.worker.is_some() {
            let _ = self.sender.send(Request::Stop);
        }
    }
}

fn run(receiver: Receiver<Request>, mut deliver: impl FnMut(&str) -> SpeechResult) {
    for request in receiver {
        match request {
            Request::Speak {
                text,
                should_speak,
                reply,
            } => {
                if should_speak() {
                    reply(deliver(&text));
                }
            }
            Request::Stop => break,
        }
    }
}

#[derive(Default)]
struct ReaderLibraries(Vec<(BackendId, HMODULE)>);

impl ReaderLibraries {
    fn load(&mut self, id: BackendId) -> Result<(), String> {
        let name = match id {
            BackendId::PC_TALKER => w!("PCTKUSR.dll"),
            BackendId::ZDSR => w!("ZDSRAPI_x64.dll"),
            BackendId::BOY_PC_READER => w!("byctrl-x64.dll"),
            _ => return Ok(()),
        };
        if self.0.iter().any(|(loaded, _)| *loaded == id) {
            return Ok(());
        }
        // SAFETY: Each constant is a valid, null-terminated UTF-16 library name.
        let library = unsafe { LoadLibraryW(name) }
            .map_err(|error| format!("Cannot load reader library for {id:?}: {error}"))?;
        self.0.push((id, library));
        Ok(())
    }
}

impl Drop for ReaderLibraries {
    fn drop(&mut self) {
        for (_, library) in self.0.drain(..) {
            // SAFETY: Each handle came from a successful LoadLibraryW call and is freed once;
            // reader backends have already been dropped before these handles are released.
            let _ = unsafe { FreeLibrary(library) };
        }
    }
}

/// Loads `prism.dll` from the `speech` folder. The application delay-loads it,
/// so a Prism call made without it would end the process.
fn load_prism() -> Result<(), String> {
    let program = env::current_exe().map_err(|error| format!("Cannot find Goldfinch: {error}"))?;
    let library = program.with_file_name("speech").join("prism.dll");
    // SAFETY: `HSTRING` is a valid, null-terminated UTF-16 path. The library stays loaded.
    let loaded = unsafe { LoadLibraryW(&HSTRING::from(library.as_os_str())) };
    // Test executables have no `speech` folder; Windows loaded the DLL as they started.
    // SAFETY: The module name is a valid, null-terminated UTF-16 string.
    if loaded.is_err() && unsafe { GetModuleHandleW(w!("prism.dll")) }.is_err() {
        return Err(format!("Cannot load {}", library.display()));
    }
    Ok(())
}

fn speak<'a>(
    prism: &'a Prism,
    libraries: &mut ReaderLibraries,
    active: &mut Option<(BackendId, prismer::Backend<'a>)>,
    text: &str,
) -> SpeechResult {
    let supported_readers = &[
        BackendId::NVDA,
        BackendId::JAWS,
        BackendId::ZDSR,
        BackendId::ZOOM_TEXT,
        BackendId::BOY_PC_READER,
        BackendId::PC_TALKER,
        BackendId::SENSE_READER,
        BackendId::SYSTEM_ACCESS,
        BackendId::WINDOW_EYES,
    ];
    select_reader(prism, libraries, active, supported_readers)?;
    let Some((_, backend)) = active.as_ref() else {
        return Ok(SpeechDelivery::NoReader);
    };
    // `output` also reaches a braille display, where the reader supports it.
    let result = if backend.supports(Features::OUTPUT) {
        backend.output(text, false)
    } else {
        backend.speak(text, false)
    };
    if let Err(error) = result {
        let message = format!("Cannot request speech from {}: {error}", backend.name());
        // A restarted reader leaves this connection unusable, so the next request reconnects.
        *active = None;
        return Err(message);
    }
    Ok(SpeechDelivery::Delivered {
        reader: backend.name(),
    })
}

fn select_reader<'a>(
    prism: &'a Prism,
    libraries: &mut ReaderLibraries,
    active: &mut Option<(BackendId, prismer::Backend<'a>)>,
    supported_readers: &[BackendId],
) -> Result<(), String> {
    let mut ids: Vec<_> = prism
        .backend_ids()
        .into_iter()
        .filter(|id| supported_readers.contains(id))
        .collect();
    ids.sort_by_key(|id| std::cmp::Reverse(prism.backend_priority(*id)));
    for id in ids {
        // PC-Talker's availability probe itself calls its optional DLL.
        if id == BackendId::PC_TALKER && libraries.load(id).is_err() {
            continue;
        }
        let backend = prism
            .create(id)
            .map_err(|error| format!("Cannot create screen reader backend: {error}"))?;
        if !backend.supports(Features::IS_SUPPORTED_AT_RUNTIME | Features::SPEAK) {
            continue;
        }
        libraries.load(id)?;
        if active.as_ref().is_none_or(|(current, _)| *current != id) {
            match backend.initialize() {
                Ok(()) => {}
                Err(prismer::Error::BackendNotAvailable) => continue,
                Err(error) => return Err(format!("Cannot initialize {}: {error}", backend.name())),
            }
            *active = Some((id, backend));
        }
        return Ok(());
    }
    *active = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_worker_starts_and_stops_without_speaking() {
        SpeechWorker::start().unwrap().shutdown().unwrap();
    }

    #[test]
    fn reader_selection_without_a_reader_never_falls_back_to_tts() {
        let prism = Prism::new().unwrap();
        let mut libraries = ReaderLibraries::default();
        let mut active = None;
        select_reader(&prism, &mut libraries, &mut active, &[]).unwrap();
        assert!(active.is_none());
    }

    #[test]
    fn pc_talker_detection_is_safe_without_its_optional_library() {
        let prism = Prism::new().unwrap();
        let mut libraries = ReaderLibraries::default();
        let mut active = None;
        select_reader(&prism, &mut libraries, &mut active, &[BackendId::PC_TALKER]).unwrap();
    }

    #[test]
    fn worker_preserves_order_and_reports_no_reader_and_failures() {
        let (sender, receiver) = mpsc::channel();
        let worker = thread::spawn(move || {
            let mut messages = Vec::new();
            run(receiver, |text| {
                messages.push(text.to_string());
                match text {
                    "unavailable" => Ok(SpeechDelivery::NoReader),
                    "failure" => Err("delivery failed".into()),
                    _ => Ok(SpeechDelivery::Delivered {
                        reader: "reader".into(),
                    }),
                }
            });
            messages
        });
        let mut results = Vec::new();
        for text in ["unavailable", "failure", "recovered"] {
            let (reply, result) = mpsc::channel();
            sender
                .send(Request::Speak {
                    text: text.into(),
                    should_speak: Box::new(|| true),
                    reply: Box::new(move |outcome| {
                        let _ = reply.send(outcome);
                    }),
                })
                .unwrap();
            results.push(result);
        }
        assert_eq!(
            results.remove(0).recv().unwrap(),
            Ok(SpeechDelivery::NoReader)
        );
        assert_eq!(
            results.remove(0).recv().unwrap(),
            Err("delivery failed".into())
        );
        assert_eq!(
            results.remove(0).recv().unwrap(),
            Ok(SpeechDelivery::Delivered {
                reader: "reader".into()
            })
        );
        sender.send(Request::Stop).unwrap();
        assert_eq!(
            worker.join().unwrap(),
            ["unavailable", "failure", "recovered"]
        );
    }
}
