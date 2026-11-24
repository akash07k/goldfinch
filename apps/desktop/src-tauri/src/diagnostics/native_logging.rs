use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use tauri_plugin_log::{Builder, RotationStrategy, Target, TargetKind};

const MAX_FILE_SIZE: usize = 3 * 1024 * 1024;
const TRUNCATED: &str = " [log entry truncated]";

pub fn native_log_builder(run_directory: &Path, initial_debug: bool) -> (Builder, Arc<AtomicBool>) {
    let debug = Arc::new(AtomicBool::new(initial_debug));
    let filter_debug = Arc::clone(&debug);
    let builder = Builder::new()
        .targets([Target::new(TargetKind::Folder {
            path: run_directory.to_path_buf(),
            file_name: Some("native".into()),
        })
        .format(|out, message, _| {
            let mut line = message.to_string();
            if line.len() >= MAX_FILE_SIZE {
                let mut end = MAX_FILE_SIZE - TRUNCATED.len() - 1;
                while !line.is_char_boundary(end) {
                    end -= 1;
                }
                line.truncate(end);
                line.push_str(TRUNCATED);
            }
            out.finish(format_args!("{line}"));
        })])
        .max_file_size(MAX_FILE_SIZE as u128)
        .rotation_strategy(RotationStrategy::KeepSome(2))
        .level(log::LevelFilter::Debug)
        .filter(move |metadata| {
            metadata.level() != log::Level::Debug || filter_debug.load(Ordering::Relaxed)
        });
    (builder, debug)
}
