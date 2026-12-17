//! Checks source trees against a limit on nonblank lines.

use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
};

const DEFAULT_LIMIT: usize = 600;
const EXCLUDED_DIRS: &[&str] = &[
    ".git",
    ".underlay",
    ".stepgate",
    "node_modules",
    "target",
    "dist",
    "coverage",
    ".cache",
    "vendor",
];
const NON_SOURCE_EXTENSIONS: &[&str] = &[
    "json", "json5", "toml", "yaml", "yml", "md", "lock", "txt", "png", "jpg", "jpeg", "gif",
    "webp", "svg", "ico", "icns", "woff", "woff2", "ttf", "otf", "wav",
];

/// An approved higher line limit for a specific source file.
#[derive(Debug)]
pub struct Exception {
    /// Path to the source file, relative to the checked root.
    pub path: PathBuf,
    /// Maximum number of nonblank lines allowed for this file.
    pub max_lines: usize,
    /// Reason for allowing the higher limit.
    pub reason: String,
}

/// A source file that exceeds its applicable line limit.
#[derive(Debug)]
pub struct Violation {
    /// Path to the source file, relative to the checked root.
    pub path: PathBuf,
    /// Number of nonblank lines found in the file.
    pub lines: usize,
    /// Maximum number of nonblank lines allowed for this file.
    pub max_lines: usize,
}

/// Checks a source tree and returns violations sorted by relative path.
///
/// # Errors
///
/// Returns an error when an exception is invalid or unused, or when the tree
/// cannot be inspected or a source file cannot be read as UTF-8.
pub fn check_tree(root: &Path, exceptions: &[Exception]) -> Result<Vec<Violation>, String> {
    let mut paths = HashSet::new();
    for exception in exceptions {
        let valid_path = !exception.path.as_os_str().is_empty()
            && exception
                .path
                .components()
                .all(|component| matches!(component, Component::Normal(_)))
            && !exception.path.to_string_lossy().contains(['*', '?']);
        if !valid_path
            || exception.max_lines <= DEFAULT_LIMIT
            || exception.reason.trim().is_empty()
            || !paths.insert(exception.path.clone())
        {
            return Err(format!(
                "Invalid line-limit exception: {}",
                exception.path.display()
            ));
        }
    }

    let mut violations = Vec::new();
    let mut used = HashSet::new();
    visit(root, root, exceptions, &mut used, &mut violations)?;
    if let Some(path) = paths.difference(&used).next() {
        return Err(format!(
            "Line-limit exception does not match a source file: {}",
            path.display()
        ));
    }
    violations.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(violations)
}

fn visit(
    root: &Path,
    directory: &Path,
    exceptions: &[Exception],
    used: &mut HashSet<PathBuf>,
    violations: &mut Vec<Violation>,
) -> Result<(), String> {
    let entries = fs::read_dir(directory)
        .map_err(|error| format!("Cannot read {}: {error}", directory.display()))?;
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("Cannot read {}: {error}", directory.display()))?;
        let path = entry.path();
        let relative = path.strip_prefix(root).map_err(|error| error.to_string())?;
        let name = entry.file_name();
        let kind = entry
            .file_type()
            .map_err(|error| format!("Cannot inspect {}: {error}", path.display()))?;
        if (kind.is_dir() || kind.is_symlink())
            && (EXCLUDED_DIRS.iter().any(|excluded| name == *excluded)
                || is_android_generated_directory(relative)
                || relative
                    == Path::new("apps")
                        .join("desktop")
                        .join("src-tauri")
                        .join("gen")
                || relative == Path::new(".agents").join("skills"))
        {
            continue;
        }
        if kind.is_symlink() {
            return Err(format!("Cannot check symbolic link: {}", path.display()));
        }
        if kind.is_dir() {
            visit(root, &path, exceptions, used, violations)?;
        } else if kind.is_file() && !is_android_wrapper_jar(relative) && !is_non_source(&path) {
            check_file(&path, relative, exceptions, used, violations)?;
        }
    }
    Ok(())
}

fn is_android_generated_directory(relative: &Path) -> bool {
    let Ok(path) = relative.strip_prefix(Path::new("apps").join("android")) else {
        return false;
    };
    path == Path::new(".gradle")
        || path == Path::new(".kotlin")
        || path == Path::new("build")
        || path == Path::new("app").join("build")
}

fn is_android_wrapper_jar(relative: &Path) -> bool {
    relative
        == Path::new("apps")
            .join("android")
            .join("gradle")
            .join("wrapper")
            .join("gradle-wrapper.jar")
}

fn is_non_source(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    if matches!(
        name.as_ref(),
        "LICENSE" | ".gitignore" | ".gitattributes" | ".gitmodules" | ".env" | ".env.test"
    ) {
        return true;
    }
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            NON_SOURCE_EXTENSIONS
                .iter()
                .any(|item| item.eq_ignore_ascii_case(extension))
        })
}

fn check_file(
    path: &Path,
    relative: &Path,
    exceptions: &[Exception],
    used: &mut HashSet<PathBuf>,
    violations: &mut Vec<Violation>,
) -> Result<(), String> {
    let content = fs::read_to_string(path)
        .map_err(|error| format!("Cannot read {} as UTF-8: {error}", path.display()))?;
    let content = content.strip_prefix('\u{feff}').unwrap_or(&content);
    let lines = content
        .split(['\r', '\n'])
        .filter(|line| !line.trim().is_empty())
        .count();
    let max_lines = exceptions
        .iter()
        .find(|exception| exception.path == relative)
        .map_or(DEFAULT_LIMIT, |exception| {
            used.insert(exception.path.clone());
            exception.max_lines
        });
    if lines > max_lines {
        violations.push(Violation {
            path: relative.to_path_buf(),
            lines,
            max_lines,
        });
    }
    Ok(())
}
