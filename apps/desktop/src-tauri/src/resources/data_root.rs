use std::{
    fs, io,
    path::{Path, PathBuf},
};

use tauri::Manager;

fn is_regular_file(path: &Path, description: &str) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "The {description} is not a regular file: {}",
                path.display()
            ),
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(io::Error::new(
            error.kind(),
            format!("Cannot inspect {description} {}: {error}", path.display()),
        )),
    }
}

/// Selects the portable data directory or resolves the installed data directory.
///
/// The installed root resolver is called only when no portable marker applies.
///
/// # Errors
///
/// Returns an error for relative paths, invalid or inaccessible markers, a
/// missing Velopack marker, or a failure to resolve the installed root.
pub fn resolve_data_root(
    executable_dir: &Path,
    installed_root: impl FnOnce() -> io::Result<PathBuf>,
) -> io::Result<PathBuf> {
    if !executable_dir.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The executable directory must be absolute",
        ));
    }

    let portable = is_regular_file(&executable_dir.join("portable"), "portable marker")?;
    if executable_dir
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("current"))
        && let Some(root) = executable_dir.parent()
    {
        let marker = root.join(".portable");
        if is_regular_file(&marker, "Velopack portable marker")? {
            return Ok(root.join("data"));
        }
        if portable
            && (is_regular_file(&executable_dir.join("sq.version"), "Velopack manifest")?
                || is_regular_file(&root.join("Update.exe"), "Velopack updater")?)
        {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                format!(
                    "The Velopack portable marker is missing: {}",
                    marker.display()
                ),
            ));
        }
    }
    if portable {
        return Ok(executable_dir.join("data"));
    }
    let root = installed_root()?;
    if !root.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The installed data root must be absolute",
        ));
    }
    Ok(root)
}

/// Resolves the data root for the running application.
///
/// # Errors
///
/// Returns an error if the executable or installed data directory cannot be
/// resolved, or if the portable layout cannot be inspected or is invalid.
pub fn resolve_for_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> io::Result<PathBuf> {
    let executable = std::env::current_exe()?;
    let executable_dir = executable
        .parent()
        .ok_or_else(|| io::Error::other("Cannot determine the executable directory"))?;
    resolve_data_root(executable_dir, || {
        app.path()
            .app_local_data_dir()
            .map_err(|error| io::Error::other(format!("Cannot resolve local app data: {error}")))
    })
}
