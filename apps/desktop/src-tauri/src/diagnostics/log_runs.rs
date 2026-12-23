use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const OWNER_MARKER: &str = ".goldfinch-run";

/// An owned directory for one application's logs.
#[derive(Debug)]
pub struct LogRun {
    /// Identifier used to name the log directory.
    pub id: String,
    /// Directory containing this run's logs.
    pub directory: PathBuf,
    /// Why older runs could not be pruned, if pruning failed.
    pub prune_warning: Option<String>,
}

fn is_run_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() == 35
        && &bytes[..4] == b"run-"
        && bytes[4..24].iter().all(u8::is_ascii_digit)
        && bytes[24] == b'-'
        && bytes[25..].iter().all(u8::is_ascii_digit)
}

fn restore_marker(path: &Path) -> io::Result<()> {
    let marker = path.join(OWNER_MARKER);
    match fs::symlink_metadata(&marker) {
        Ok(metadata) if metadata.is_file() => Ok(()),
        Ok(_) => Err(io::Error::other(
            "Log ownership marker is not a regular file",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(marker)?;
            Ok(())
        }
        Err(error) => Err(error),
    }
}

fn prune_old_runs(logs: &Path, current: &str) -> io::Result<()> {
    let mut previous = Vec::new();
    for entry in fs::read_dir(logs)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name == current || !is_run_name(name) {
            continue;
        }
        let marker = entry.path().join(OWNER_MARKER);
        match fs::symlink_metadata(&marker) {
            Ok(metadata) if metadata.is_file() => previous.push(entry.path()),
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(io::Error::new(
                    error.kind(),
                    format!(
                        "Cannot inspect log ownership marker {}: {error}",
                        marker.display()
                    ),
                ));
            }
        }
    }

    previous.sort_unstable_by(|a, b| b.file_name().cmp(&a.file_name()));
    for path in previous.iter().skip(9) {
        fs::remove_dir_all(path).map_err(|error| {
            if let Err(marker_error) = restore_marker(path) {
                return io::Error::other(format!(
                    "Cannot remove old log run {}: {error}; cannot restore its ownership marker: {marker_error}",
                    path.display()
                ));
            }
            io::Error::new(
                error.kind(),
                format!("Cannot remove old log run {}: {error}", path.display()),
            )
        })?;
    }
    Ok(())
}

/// Creates an owned log directory and retains up to nine previous owned runs.
///
/// A pruning failure does not fail the call; it is returned in [`LogRun::prune_warning`].
///
/// # Errors
///
/// Returns an error if the clock precedes the Unix epoch, or if creating
/// or marking log directories fails.
pub fn create_log_run(data_root: &Path) -> io::Result<LogRun> {
    let logs = data_root.join("logs");
    fs::create_dir_all(&logs).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("Cannot create logs directory {}: {error}", logs.display()),
        )
    })?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_nanos();
    let id = format!("run-{nanos:020}-{:010}", std::process::id());
    let directory = logs.join(&id);
    fs::create_dir(&directory).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("Cannot create log run {}: {error}", directory.display()),
        )
    })?;
    fs::write(directory.join(OWNER_MARKER), "").map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("Cannot mark log run {}: {error}", directory.display()),
        )
    })?;
    let prune_warning = prune_old_runs(&logs, &id)
        .err()
        .map(|error| format!("Cannot prune old logs: {error}"));
    Ok(LogRun {
        id,
        directory,
        prune_warning,
    })
}
