use std::{collections::HashMap, fs, io, path::Path, sync::Arc};

use crate::{sound_wave::validate_wave, sound_worker::SoundCue};

type Theme = HashMap<SoundCue, Result<Arc<[u8]>, String>>;

/// Snapshot of bundled and user-supplied sound themes.
#[derive(Debug, Default)]
pub struct SoundThemes {
    themes: HashMap<String, Theme>,
}

/// Sound bytes and any warning produced while selecting a cue.
#[derive(Debug)]
pub struct SoundSelection {
    /// Validated sound data or the built-in cue.
    pub wave: Arc<[u8]>,
    /// Explanation when an unavailable theme falls back to built-in sounds.
    pub warning: Option<String>,
}

impl SoundThemes {
    /// Loads bundled and custom themes, with custom themes replacing bundled names.
    ///
    /// Invalid individual sound files are retained as selection errors.
    ///
    /// # Errors
    ///
    /// Returns an error if theme directories cannot be read or a theme name is not Unicode.
    pub fn discover(data_root: &Path, bundled_sounds: &Path) -> io::Result<Self> {
        let mut themes = HashMap::new();
        for directory in [bundled_sounds.to_path_buf(), data_root.join("sounds")] {
            let entries = match fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            for entry in entries {
                let entry = entry?;
                if !entry.file_type()?.is_dir() {
                    continue;
                }
                let name = entry.file_name().into_string().map_err(|_| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "Sound theme name is not Unicode",
                    )
                })?;
                let mut sounds = HashMap::new();
                for cue in SoundCue::ALL {
                    let path = entry.path().join(cue.filename());
                    match fs::symlink_metadata(&path) {
                        Ok(_) => {}
                        Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                        Err(error) => {
                            sounds.insert(
                                cue,
                                Err(format!("Cannot inspect {}: {error}", path.display())),
                            );
                            continue;
                        }
                    }
                    match fs::read(&path) {
                        Ok(bytes) => {
                            let sound = validate_wave(&bytes)
                                .map(|()| Arc::from(bytes))
                                .map_err(|error| format!("Cannot use {}: {error}", path.display()));
                            sounds.insert(cue, sound);
                        }
                        Err(error) => {
                            sounds.insert(
                                cue,
                                Err(format!("Cannot read {}: {error}", path.display())),
                            );
                        }
                    }
                }
                themes.insert(name, sounds);
            }
        }
        Ok(Self { themes })
    }

    /// Selects a cue from a theme, falling back to built-in sounds where needed.
    ///
    /// # Errors
    ///
    /// Returns an error if the selected custom cue could not be read or validated.
    pub fn select(&self, theme: &str, cue: SoundCue) -> Result<SoundSelection, String> {
        if theme.is_empty() {
            return Ok(SoundSelection {
                wave: cue.builtin(),
                warning: None,
            });
        }
        let Some(sounds) = self.themes.get(theme) else {
            return Ok(SoundSelection {
                wave: cue.builtin(),
                warning: Some(format!(
                    "Sound theme '{theme}' was not found; using built-in sounds."
                )),
            });
        };
        let wave = match sounds.get(&cue) {
            Some(Ok(wave)) => Arc::clone(wave),
            Some(Err(error)) => return Err(error.clone()),
            None => cue.builtin(),
        };
        Ok(SoundSelection {
            wave,
            warning: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::Mutex,
        time::{SystemTime, UNIX_EPOCH},
    };

    use super::*;
    use crate::{
        feedback_coordinator::{ConversationFeedback, FeedbackKind, SoundOrder},
        feedback_delivery::FeedbackDelivery,
        startup_state::StartupState,
    };

    struct Capture(Mutex<Vec<String>>);

    impl log::Log for Capture {
        fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
            metadata.level() <= log::Level::Warn
        }

        fn log(&self, record: &log::Record<'_>) {
            if self.enabled(record.metadata()) {
                self.0.lock().unwrap().push(record.args().to_string());
            }
        }

        fn flush(&self) {}
    }

    static CAPTURE: Capture = Capture(Mutex::new(Vec::new()));

    fn root() -> std::path::PathBuf {
        crate::test_temp::root().join(format!(
            "goldfinch-sound-themes-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn invalid_sound_keeps_the_path_in_the_warning_but_not_the_log() {
        log::set_logger(&CAPTURE).unwrap();
        log::set_max_level(log::LevelFilter::Warn);
        let root = root();
        let folder = root.join("sounds").join("PrivateFixture");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("completion.wav");
        fs::write(&path, b"invalid").unwrap();
        let state = Arc::new(Mutex::new(StartupState::default()));
        let delivery = Arc::new(FeedbackDelivery::new(Arc::clone(&state)));
        delivery.initialize_sounds(&root, &root.join("bundled"));
        delivery
            .deliver(
                ConversationFeedback {
                    kind: FeedbackKind::Completion,
                    session_id: Some("session".into()),
                    session_label: None,
                    operation_id: None,
                    message: "Finished".into(),
                    foreground_message: None,
                    completion: true,
                    speech: false,
                    sound: true,
                    sound_order: SoundOrder::SoundFirst,
                    sound_theme: "PrivateFixture".into(),
                },
                || Ok(true),
            )
            .unwrap();
        let warning = state.lock().unwrap().snapshot().message.unwrap();
        assert!(warning.contains(&path.display().to_string()));
        let log = CAPTURE.0.lock().unwrap().join("\n");
        assert!(log.contains("Native feedback warning: sound-selection"));
        assert!(!log.contains(&path.display().to_string()));
        assert!(!log.contains("PrivateFixture"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn snapshots_custom_sounds_and_falls_back_for_missing_files_and_themes() {
        let root = root();
        let folder = root.join("sounds").join("Ocean");
        fs::create_dir_all(&folder).unwrap();
        let custom = SoundCue::Input.builtin();
        fs::write(folder.join("completion.wav"), &custom).unwrap();
        let themes = SoundThemes::discover(&root, &root.join("bundled")).unwrap();
        fs::write(folder.join("completion.wav"), b"invalid").unwrap();
        fs::create_dir(root.join("sounds").join("New")).unwrap();
        let selected = themes.select("Ocean", SoundCue::Completion).unwrap();
        assert_eq!(selected.wave, custom);
        assert!(selected.warning.is_none());
        assert_eq!(
            themes.select("Ocean", SoundCue::Error).unwrap().wave,
            SoundCue::Error.builtin()
        );
        assert!(
            themes
                .select("New", SoundCue::Input)
                .unwrap()
                .warning
                .is_some()
        );
        let refreshed = SoundThemes::discover(&root, &root.join("bundled")).unwrap();
        assert!(refreshed.select("Ocean", SoundCue::Completion).is_err());
        assert!(
            refreshed
                .select("New", SoundCue::Input)
                .unwrap()
                .warning
                .is_none()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_sound_root_uses_builtins_and_invalid_files_report_failure() {
        let root = root();
        let themes = SoundThemes::discover(&root, &root.join("bundled")).unwrap();
        assert!(
            themes
                .select("", SoundCue::Typing)
                .unwrap()
                .warning
                .is_none()
        );
        assert!(
            themes
                .select("Missing", SoundCue::Typing)
                .unwrap()
                .warning
                .is_some()
        );
        let folder = root.join("sounds").join("Broken");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("generation.wav"), b"bad").unwrap();
        fs::create_dir(folder.join("input.wav")).unwrap();
        let themes = SoundThemes::discover(&root, &root.join("bundled")).unwrap();
        assert!(themes.select("Broken", SoundCue::Typing).is_err());
        assert!(themes.select("Broken", SoundCue::Input).is_err());
        assert_eq!(
            themes.select("Broken", SoundCue::Thinking).unwrap().wave,
            SoundCue::Thinking.builtin()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn custom_theme_replaces_same_named_bundle_and_missing_cues_use_builtins() {
        let root = root();
        let bundled = root.join("bundled");
        let supplied = bundled.join("finch");
        let custom = root.join("sounds").join("finch");
        fs::create_dir_all(&supplied).unwrap();
        let supplied_stop = SoundCue::Input.builtin();
        fs::write(supplied.join("stop.wav"), &supplied_stop).unwrap();
        let themes = SoundThemes::discover(&root, &bundled).unwrap();
        assert_eq!(
            themes.select("finch", SoundCue::Stop).unwrap().wave,
            supplied_stop
        );
        fs::create_dir_all(&custom).unwrap();
        let custom_completion = SoundCue::Queue.builtin();
        fs::write(custom.join("completion.wav"), &custom_completion).unwrap();
        let themes = SoundThemes::discover(&root, &bundled).unwrap();
        assert_eq!(
            themes.select("finch", SoundCue::Completion).unwrap().wave,
            custom_completion
        );
        assert_eq!(
            themes.select("finch", SoundCue::Stop).unwrap().wave,
            SoundCue::Stop.builtin()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn supplied_finch_cues_are_valid_and_selected() {
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR")).join("sounds");
        let root = root();
        let themes = SoundThemes::discover(&root, &bundled).unwrap();
        for cue in SoundCue::ALL {
            let expected = fs::read(bundled.join("finch").join(cue.filename())).unwrap();
            let selected = themes.select("finch", cue).unwrap();
            assert!(selected.warning.is_none());
            assert_eq!(selected.wave.as_ref(), expected);
        }
    }
}
