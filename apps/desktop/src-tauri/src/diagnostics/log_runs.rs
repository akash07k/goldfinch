use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::payload::{PackageInfo, Payload};

const OWNER_MARKER: &str = ".goldfinch-run";
const MANIFEST: &str = "run.json";
const RETAINED_RUNS: usize = 10;

#[derive(Debug, Default)]
#[repr(C)]
#[cfg(windows)]
struct SystemTimeParts {
    year: u16,
    month: u16,
    day_of_week: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    milliseconds: u16,
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    #[link_name = "GetLocalTime"]
    fn get_local_time(value: *mut SystemTimeParts);
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RunManifest {
    format_version: u32,
    run_id: String,
    pid: u32,
    started_at_local: String,
    started_at_utc: String,
    started_at_epoch_ms: u128,
    data_root: String,
    runtime: RuntimeManifest,
    package: Option<PackageManifest>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeManifest {
    os: String,
    arch: String,
    build: String,
    webview: WebViewManifest,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PackageManifest {
    app_version: String,
    bun_version: String,
    pi_version: Option<String>,
    git_revision: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum WebViewManifest {
    Available { version: String },
    Unavailable { reason: String },
}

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

fn legacy_run_time(name: &str) -> Option<u128> {
    let bytes = name.as_bytes();
    if !(bytes.len() == 35
        && &bytes[..4] == b"run-"
        && bytes[4..24].iter().all(u8::is_ascii_digit)
        && bytes[24] == b'-'
        && bytes[25..].iter().all(u8::is_ascii_digit))
    {
        return None;
    }
    str::from_utf8(&bytes[4..24]).ok()?.parse().ok()
}

fn is_readable_run_name(name: &str) -> bool {
    let Some((timestamp, rest)) = name.split_once("--pid-") else {
        return false;
    };
    let Some((pid, suffix)) = rest.split_once("--run-") else {
        return false;
    };
    let Some((date, time)) = timestamp.split_once('_') else {
        return false;
    };
    date.len() == 10
        && date.as_bytes()[4] == b'-'
        && date.as_bytes()[7] == b'-'
        && date
            .bytes()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7) || byte.is_ascii_digit())
        && time.len() == 12
        && time.as_bytes()[2] == b'-'
        && time.as_bytes()[5] == b'-'
        && time.as_bytes()[8] == b'.'
        && time
            .bytes()
            .enumerate()
            .all(|(index, byte)| matches!(index, 2 | 5 | 8) || byte.is_ascii_digit())
        && !pid.is_empty()
        && pid.bytes().all(|byte| byte.is_ascii_digit())
        && suffix.len() == 6
        && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn run_time(path: &Path, name: &str) -> io::Result<u128> {
    let legacy = legacy_run_time(name);
    let manifest_path = path.join(MANIFEST);
    match fs::symlink_metadata(&manifest_path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return legacy.ok_or(error),
        Err(error) => return Err(error),
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Log run manifest is not a regular file",
            ));
        }
    }
    let contents = fs::read(manifest_path)?;
    let manifest: RunManifest = serde_json::from_slice(&contents).map_err(io::Error::other)?;
    let name_matches = if let Some(nanos) = legacy {
        name[25..].parse::<u32>().ok() == Some(manifest.pid)
            && nanos / 1_000_000 == manifest.started_at_epoch_ms
    } else {
        name.split_once("--pid-")
            .and_then(|(local, rest)| {
                let (pid, _) = rest.split_once("--run-")?;
                Some(local == manifest.started_at_local && pid.parse::<u32>().ok()? == manifest.pid)
            })
            .unwrap_or(false)
    };
    if manifest.format_version != 1 || manifest.run_id != name || !name_matches {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid run manifest identity",
        ));
    }
    if utc_timestamp(manifest.started_at_epoch_ms)? != manifest.started_at_utc {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Inconsistent run manifest timestamp",
        ));
    }
    match legacy {
        Some(nanos) => Ok(nanos),
        None => manifest
            .started_at_epoch_ms
            .checked_mul(1_000_000)
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidData, "Invalid run manifest timestamp")
            }),
    }
}

fn utc_timestamp(epoch_ms: u128) -> io::Result<String> {
    let seconds = i64::try_from(epoch_ms / 1000).map_err(io::Error::other)?;
    let shifted = seconds.div_euclid(86_400) + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let day_of_era = shifted - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    };
    if month <= 2 {
        year += 1;
    }
    let second_of_day = seconds.rem_euclid(86_400);
    let hour = second_of_day / 3_600;
    let minute = (second_of_day % 3_600) / 60;
    let second = second_of_day % 60;
    let milliseconds = epoch_ms % 1000;
    Ok(format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{milliseconds:03}Z"
    ))
}

#[cfg(windows)]
fn local_timestamp() -> String {
    let mut parts = SystemTimeParts::default();
    // SAFETY: parts is writable SYSTEMTIME-compatible storage.
    unsafe { get_local_time(&raw mut parts) };
    format!(
        "{:04}-{:02}-{:02}_{:02}-{:02}-{:02}.{:03}",
        parts.year,
        parts.month,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
        parts.milliseconds
    )
}

#[cfg(not(windows))]
fn local_timestamp(epoch_ms: u128) -> io::Result<String> {
    let utc = utc_timestamp(epoch_ms)?;
    Ok(format!(
        "{}_{}",
        &utc[..10],
        utc[11..].replace(':', "-").trim_end_matches('Z')
    ))
}

fn reserve_run_directory(
    logs: &Path,
    local: &str,
    pid: u32,
    base: u32,
) -> io::Result<(String, PathBuf)> {
    (0..=0xff_ff)
        .find_map(|offset| {
            let suffix = base.wrapping_add(offset) & 0x00ff_ffff;
            let id = format!("{local}--pid-{pid}--run-{suffix:06x}");
            let directory = logs.join(&id);
            match fs::create_dir(&directory) {
                Ok(()) => Some(Ok((id, directory))),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => None,
                Err(error) => Some(Err(io::Error::new(
                    error.kind(),
                    format!("Cannot create log run {}: {error}", directory.display()),
                ))),
            }
        })
        .ok_or_else(|| io::Error::other("Cannot allocate a unique log run name"))?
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
    let mut warning = None;
    for entry in fs::read_dir(logs)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name == current || (legacy_run_time(name).is_none() && !is_readable_run_name(name)) {
            continue;
        }
        let marker = entry.path().join(OWNER_MARKER);
        match fs::symlink_metadata(&marker) {
            Ok(metadata) if metadata.is_file() => {
                let path = entry.path();
                match run_time(&path, name) {
                    Ok(time) => previous.push((time, path)),
                    Err(error) => {
                        warning.get_or_insert_with(|| {
                            io::Error::new(
                                error.kind(),
                                format!("Cannot verify log run {}: {error}", path.display()),
                            )
                        });
                    }
                }
            }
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

    previous.sort_unstable_by(|(left, left_path), (right, right_path)| {
        right
            .cmp(left)
            .then_with(|| right_path.file_name().cmp(&left_path.file_name()))
    });
    for (_, path) in previous.iter().skip(RETAINED_RUNS - 1) {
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
    match warning {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// Creates an owned log directory and retains nine verified previous owned runs.
///
/// A manifest or pruning failure is returned in [`LogRun::prune_warning`].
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
    let epoch_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_millis();
    let utc = utc_timestamp(epoch_ms)?;
    #[cfg(windows)]
    let local = local_timestamp();
    #[cfg(not(windows))]
    let local = local_timestamp(epoch_ms)?;
    let pid = std::process::id();
    let base = u32::try_from(epoch_ms & 0xffff_ffff).map_err(io::Error::other)? ^ pid;
    let (id, directory) = reserve_run_directory(&logs, &local, pid, base)?;
    fs::write(directory.join(OWNER_MARKER), "").map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("Cannot mark log run {}: {error}", directory.display()),
        )
    })?;
    let manifest = RunManifest {
        format_version: 1,
        run_id: id.clone(),
        pid,
        started_at_local: local,
        started_at_utc: utc,
        started_at_epoch_ms: epoch_ms,
        data_root: data_root.to_string_lossy().into_owned(),
        runtime: RuntimeManifest {
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            build: if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            }
            .into(),
            webview: WebViewManifest::Unavailable {
                reason: "WebView version is reported after frontend startup.".into(),
            },
        },
        package: None,
    };
    let manifest_warning = serde_json::to_vec_pretty(&manifest)
        .map_err(io::Error::other)
        .and_then(|contents| fs::write(directory.join(MANIFEST), contents))
        .err()
        .map(|error| {
            format!(
                "Cannot write log run manifest {}: {error}",
                directory.display()
            )
        });
    let pruning_warning = prune_old_runs(&logs, &id)
        .err()
        .map(|error| format!("Cannot prune old logs: {error}"));
    let prune_warning = match (manifest_warning, pruning_warning) {
        (Some(manifest), Some(pruning)) => Some(format!("{manifest}; {pruning}")),
        (Some(warning), None) | (None, Some(warning)) => Some(warning),
        (None, None) => None,
    };
    Ok(LogRun {
        id,
        directory,
        prune_warning,
    })
}

impl LogRun {
    fn update_manifest(&self, update: impl FnOnce(&mut RunManifest)) -> io::Result<()> {
        let path = self.directory.join(MANIFEST);
        let mut manifest: RunManifest =
            serde_json::from_slice(&fs::read(&path)?).map_err(io::Error::other)?;
        update(&mut manifest);
        fs::write(
            path,
            serde_json::to_vec_pretty(&manifest).map_err(io::Error::other)?,
        )
    }

    /// Records the `WebView` version or the reason it is unavailable.
    ///
    /// # Errors
    ///
    /// Returns an error if the run manifest cannot be read or updated.
    pub fn set_webview_startup(&self, result: Result<String, String>) -> io::Result<()> {
        self.update_manifest(|manifest| {
            manifest.runtime.webview = match result {
                Ok(version) if !version.trim().is_empty() => WebViewManifest::Available { version },
                Ok(_) => WebViewManifest::Unavailable {
                    reason: "WebView version was unavailable at frontend startup.".into(),
                },
                Err(reason) => WebViewManifest::Unavailable {
                    reason: format!("WebView version unavailable: {reason}"),
                },
            };
        })
    }

    /// Records the validated application and bundled runtime versions.
    ///
    /// # Errors
    ///
    /// Returns an error if the run manifest cannot be read or updated.
    pub fn set_package_identity(
        &self,
        payload: &Payload,
        package: Option<&PackageInfo>,
    ) -> io::Result<()> {
        self.update_manifest(|manifest| {
            manifest.package = Some(PackageManifest {
                app_version: payload.app_version.clone(),
                bun_version: payload.bun_version.clone(),
                pi_version: package.map(|info| info.pi_version.clone()),
                git_revision: option_env!("GOLDFINCH_GIT_SHA").map(str::to_owned),
            });
        })
    }
}

#[cfg(test)]
#[path = "../../tests/common/temp.rs"]
mod test_temp;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_run_name_is_not_overwritten() {
        let root = test_temp::root().join(format!(
            "goldfinch-run-collision-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let (_, first) =
            reserve_run_directory(&root, "2025-01-01_00-00-00.000", 1, u32::MAX).unwrap();
        fs::write(first.join("keep"), "original").unwrap();
        let (_, second) =
            reserve_run_directory(&root, "2025-01-01_00-00-00.000", 1, u32::MAX).unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read_to_string(first.join("keep")).unwrap(), "original");
        fs::remove_dir_all(root).unwrap();
    }
}
