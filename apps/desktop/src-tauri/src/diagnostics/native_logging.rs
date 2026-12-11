use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use tauri_plugin_log::{Builder, RotationStrategy, Target, TargetKind};

const MAX_FILE_SIZE_KIB: u16 = 3 * 1024;
const TRUNCATED: &str = " [log entry truncated]";

/// The initial setting for debug log messages.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
pub enum DebugLogging {
    /// Include debug messages.
    Enabled,
    /// Exclude debug messages until enabled.
    Disabled,
}

/// Builds the native logger and returns the switch controlling debug messages.
pub fn native_log_builder(
    run_directory: &Path,
    initial_debug: DebugLogging,
) -> (Builder, Arc<AtomicBool>) {
    let debug = Arc::new(AtomicBool::new(initial_debug == DebugLogging::Enabled));
    let filter_debug = Arc::clone(&debug);
    let max_file_size = usize::from(MAX_FILE_SIZE_KIB) * 1024;
    let builder = Builder::new()
        .targets([Target::new(TargetKind::Folder {
            path: run_directory.to_path_buf(),
            file_name: Some("native".into()),
        })
        .format(move |out, message, _| {
            let mut line = message.to_string();
            if line.len() >= max_file_size {
                let mut end = max_file_size - TRUNCATED.len() - 1;
                while !line.is_char_boundary(end) {
                    end -= 1;
                }
                line.truncate(end);
                line.push_str(TRUNCATED);
            }
            out.finish(format_args!("{line}"));
        })])
        .max_file_size(u128::from(MAX_FILE_SIZE_KIB) * 1024)
        .rotation_strategy(RotationStrategy::KeepSome(2))
        .level(log::LevelFilter::Debug)
        .filter(move |metadata| {
            metadata.level() != log::Level::Debug || filter_debug.load(Ordering::Relaxed)
        });
    (builder, debug)
}
