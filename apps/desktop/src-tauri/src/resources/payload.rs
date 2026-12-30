use std::{
    fs, io,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    #[serde(rename = "formatVersion")]
    format: u32,
    #[serde(rename = "nativeApiVersion")]
    native_api: u32,
    #[serde(rename = "appVersion")]
    app: String,
    #[serde(rename = "bunVersion")]
    bun: String,
}

#[derive(Deserialize)]
struct PiPackage {
    version: String,
}

/// Versions from the installed backend bundle.
#[derive(Clone, Debug)]
pub struct PackageInfo {
    /// Bundled Bun version.
    pub bun_version: String,
    /// Bundled Pi version.
    pub pi_version: String,
}

/// Paths and versions from a validated bundled application payload.
#[derive(Debug)]
pub struct Payload {
    /// Path to the bundled backend executable.
    pub backend: PathBuf,
    /// Path to the bundled Pi resources.
    pub pi_resources: PathBuf,
    /// Application version declared by the manifest.
    pub app_version: String,
    /// Bun version declared by the manifest.
    pub bun_version: String,
}

/// Reads the bundled runtime versions for diagnostics.
///
/// # Errors
///
/// Returns an error when the Pi package metadata is unavailable or invalid.
pub fn package_info(payload: &Payload) -> io::Result<PackageInfo> {
    read_package_info(&payload.pi_resources, &payload.bun_version)
}

/// Reads bundled runtime versions without starting or validating the backend.
///
/// # Errors
///
/// Returns an error when the application or Pi metadata is unavailable or invalid.
pub fn package_info_from_resources(resource_root: &Path) -> io::Result<PackageInfo> {
    if !resource_root.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The resource directory must be absolute",
        ));
    }
    let manifest = read_manifest(resource_root)?;
    read_package_info(&resource_root.join("pi"), &manifest.bun)
}

fn read_package_info(pi_resources: &Path, bun_version: &str) -> io::Result<PackageInfo> {
    let path = pi_resources.join("package.json");
    let contents = fs::read(&path).map_err(|error| {
        io::Error::new(error.kind(), format!("Cannot read Pi metadata: {error}"))
    })?;
    let package: PiPackage = serde_json::from_slice(&contents).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Invalid Pi metadata: {error}"),
        )
    })?;
    let valid_identity = |value: &str| {
        !value.is_empty()
            && value.len() <= 128
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._+:-".contains(&byte))
    };
    if !valid_identity(&package.version) || !valid_identity(bun_version) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid bundled runtime version",
        ));
    }
    Ok(PackageInfo {
        bun_version: bun_version.to_owned(),
        pi_version: package.version,
    })
}

/// Validates the payload manifest and required files under the given roots.
///
/// # Errors
///
/// Returns an error if a root is relative, the manifest is invalid or
/// unsupported, or any required file is missing or inaccessible.
pub fn inspect(package_root: &Path, resource_root: &Path) -> io::Result<Payload> {
    if !package_root.is_absolute() || !resource_root.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The package and resource directories must be absolute",
        ));
    }
    let manifest = read_manifest(resource_root)?;
    let pi_resources = resource_root.join("pi");
    let backend = package_root.join("backend.exe");
    for path in [
        &backend,
        &pi_resources.join("llama-provider.js"),
        &package_root.join("photon").join("photon_rs_bg.wasm"),
        &pi_resources.join("package.json"),
        &pi_resources.join("theme").join("dark.json"),
        &pi_resources.join("theme").join("light.json"),
    ] {
        require_file(path)?;
    }
    Ok(Payload {
        backend,
        pi_resources,
        app_version: manifest.app,
        bun_version: manifest.bun,
    })
}

fn read_manifest(resource_root: &Path) -> io::Result<Manifest> {
    let manifest_path = resource_root.join("app").join("manifest.json");
    let contents = fs::read(&manifest_path).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!(
                "Cannot read app manifest {}: {error}",
                manifest_path.display()
            ),
        )
    })?;
    let manifest: Manifest = serde_json::from_slice(&contents).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Invalid app manifest {}: {error}", manifest_path.display()),
        )
    })?;
    if manifest.format != 1
        || manifest.native_api != 1
        || manifest.app.trim().is_empty()
        || manifest.bun.trim().is_empty()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "Unsupported or invalid app manifest: {}",
                manifest_path.display()
            ),
        ));
    }

    Ok(manifest)
}

/// Checks the bundled Bun version against the manifest within `timeout`.
///
/// # Errors
///
/// Returns an error for invalid inputs, process or output failures, timeout,
/// malformed output, or a version mismatch.
///
/// # Panics
///
/// Panics if a spawned process does not provide the stdout pipe requested here.
pub fn check_runtime_version(bun: &Path, expected: &str, timeout: Duration) -> io::Result<()> {
    if !bun.is_absolute() || expected.trim().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid runtime path or version",
        ));
    }
    Instant::now()
        .checked_add(timeout)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid runtime timeout"))?;
    if timeout.is_zero() {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "Bundled Bun version check timed out",
        ));
    }
    let mut command = Command::new(bun);
    command
        .arg("--version")
        .env("BUN_BE_BUN", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("Cannot run bundled Bun {}: {error}", bun.display()),
        )
    })?;
    let started = Instant::now();
    let stdout = child.stdout.take().expect("piped stdout");
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take(257).read_to_end(&mut bytes).map(|_| bytes);
        let _ = sender.send(result);
    });
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        let remaining = timeout.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            child.kill().map_err(|error| {
                io::Error::other(format!("Cannot stop timed-out Bun version check: {error}"))
            })?;
            child.wait()?;
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Bundled Bun version check timed out",
            ));
        }
        thread::sleep(remaining.min(Duration::from_millis(20)));
    };
    if !status.success() {
        return Err(io::Error::other(format!(
            "Bundled Bun version check failed with {status}"
        )));
    }
    let bytes = receiver
        .recv_timeout(timeout.saturating_sub(started.elapsed()))
        .map_err(|error| io::Error::other(format!("Cannot read bundled Bun version: {error}")))??;
    if bytes.len() > 256 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Bundled Bun version output is too long",
        ));
    }
    let actual = std::str::from_utf8(&bytes)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?
        .trim();
    if actual != expected {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Bundled Bun version {actual:?} does not match required version {expected:?}"),
        ));
    }
    Ok(())
}

fn require_file(path: &Path) -> io::Result<()> {
    let metadata = fs::metadata(path).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("Cannot inspect required file {}: {error}", path.display()),
        )
    })?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Required path is not a file: {}", path.display()),
        ));
    }
    Ok(())
}
