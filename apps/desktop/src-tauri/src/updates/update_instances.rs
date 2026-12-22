use std::{
    ffi::OsString,
    fs, io,
    mem::size_of,
    os::windows::{
        ffi::OsStringExt,
        io::{FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};

use windows_sys::Win32::{
    Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
    System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    },
};

use crate::process_identity::{process_disappeared, process_path, same_path};

/// Checks whether another process is using this portable installation.
///
/// # Errors
///
/// Returns an error when another process is found or process inspection fails.
pub fn ensure_no_other_instance(package_root: &Path) -> io::Result<()> {
    let executables = [
        package_root.join("Goldfinch.exe"),
        package_root.join("Update.exe"),
        package_root.join("current").join("Goldfinch.exe"),
        package_root.join("current").join("backend.exe"),
    ];
    if let Some(pid) = find_process(&executables, std::process::id())? {
        return Err(io::Error::other(format!(
            "Another Goldfinch process ({pid}) is using this package. Close it and retry."
        )));
    }
    Ok(())
}

fn find_process(paths: &[PathBuf], exclude_pid: u32) -> io::Result<Option<u32>> {
    find_process_with(paths, exclude_pid, process_path)
}

fn find_process_with(
    paths: &[PathBuf],
    exclude_pid: u32,
    mut image_path: impl FnMut(u32) -> io::Result<PathBuf>,
) -> io::Result<Option<u32>> {
    let paths = paths
        .iter()
        .map(|path| {
            fs::canonicalize(path).map_err(|error| {
                io::Error::other(format!(
                    "Cannot inspect {}: {error}. Check access or restore the missing file, then retry.",
                    path.display()
                ))
            })
        })
        .collect::<io::Result<Vec<_>>>()?;
    // SAFETY: The process snapshot flags and process ID are passed by value.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: A successful snapshot call returns a new owned handle.
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let handle = std::os::windows::io::AsRawHandle::as_raw_handle(&snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: u32::try_from(size_of::<PROCESSENTRY32W>())
            .map_err(|_| io::Error::other("Process entry structure is too large"))?,
        ..Default::default()
    };
    // SAFETY: The snapshot handle is live and entry has the required size and writable storage.
    let mut has_entry = unsafe { Process32FirstW(handle, &raw mut entry) };
    loop {
        if has_entry == 0 {
            let error = io::Error::last_os_error();
            return if error
                .raw_os_error()
                .and_then(|code| u32::try_from(code).ok())
                == Some(ERROR_NO_MORE_FILES)
            {
                Ok(None)
            } else {
                Err(error)
            };
        }
        let name_end = entry
            .szExeFile
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(entry.szExeFile.len());
        let name = OsString::from_wide(&entry.szExeFile[..name_end]);
        if entry.th32ProcessID != exclude_pid
            && paths.iter().any(|path| {
                path.file_name().is_some_and(|candidate| {
                    candidate
                        .to_string_lossy()
                        .eq_ignore_ascii_case(&name.to_string_lossy())
                })
            })
        {
            match image_path(entry.th32ProcessID) {
                Ok(image) => {
                    let image = fs::canonicalize(image)?;
                    for path in &paths {
                        if same_path(&image, path)? {
                            return Ok(Some(entry.th32ProcessID));
                        }
                    }
                }
                // An exited process is not using the package; move to the next entry.
                Err(error) if process_disappeared(&error) => {}
                Err(error) => return Err(error),
            }
        }
        // SAFETY: The live snapshot and initialized entry remain valid throughout enumeration.
        has_entry = unsafe { Process32NextW(handle, &raw mut entry) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        process::{Child, Command, Stdio},
        sync::mpsc,
        thread,
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    struct ExecutableFixture(PathBuf);

    impl ExecutableFixture {
        fn new() -> Self {
            let root = crate::test_temp::root().join(format!(
                "goldfinch-process-check-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&root).unwrap();
            fs::copy(
                std::env::current_exe().unwrap(),
                root.join("process-check.exe"),
            )
            .unwrap();
            Self(root)
        }

        fn executable(&self) -> PathBuf {
            self.0.join("process-check.exe")
        }
    }

    impl Drop for ExecutableFixture {
        fn drop(&mut self) {
            if let Err(error) = fs::remove_dir_all(&self.0) {
                eprintln!("Cannot remove process-check fixture: {error}");
            }
        }
    }

    struct ChildGuard(Child);

    impl Drop for ChildGuard {
        fn drop(&mut self) {
            if let Err(error) = self.0.kill()
                && self.0.try_wait().ok().flatten().is_none()
            {
                eprintln!("Cannot stop process-check fixture: {error}");
            }
            if let Err(error) = self.0.wait() {
                eprintln!("Cannot wait for process-check fixture: {error}");
            }
        }
    }

    #[test]
    fn process_check_child() {
        if std::env::var_os("GOLDFINCH_PROCESS_CHECK_CHILD").is_some() {
            println!("process-check-ready");
            let mut input = [0];
            std::io::stdin().read_exact(&mut input).unwrap();
        }
    }

    #[test]
    fn detects_another_process_using_the_same_executable() {
        let fixture = ExecutableFixture::new();
        let executable = fixture.executable();
        assert_eq!(
            find_process(std::slice::from_ref(&executable), std::process::id()).unwrap(),
            None
        );
        let child = Command::new(&executable)
            .args([
                "--exact",
                "update_instances::tests::process_check_child",
                "--nocapture",
            ])
            .env("GOLDFINCH_PROCESS_CHECK_CHILD", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut child = ChildGuard(child);
        let stdout = child.0.stdout.take().unwrap();
        let (ready, result) = mpsc::channel();
        let reader = thread::spawn(move || {
            let mut stdout = BufReader::new(stdout);
            let mut line = String::new();
            let mut announced = false;
            loop {
                line.clear();
                match stdout.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) if !announced && line.contains("process-check-ready") => {
                        let _ = ready.send(());
                        announced = true;
                    }
                    Ok(_) => {}
                }
            }
        });
        result
            .recv_timeout(Duration::from_secs(10))
            .expect("process-check fixture did not become ready");
        assert_eq!(
            find_process(std::slice::from_ref(&executable), std::process::id()).unwrap(),
            Some(child.0.id())
        );
        child.0.stdin.as_mut().unwrap().write_all(&[1]).unwrap();
        assert!(child.0.wait().unwrap().success());
        reader.join().unwrap();
        assert_eq!(
            find_process(&[executable], std::process::id()).unwrap(),
            None
        );
    }

    #[test]
    fn finds_the_running_executable_and_excludes_the_current_process() {
        let executable = std::env::current_exe().unwrap();
        let current = std::process::id();
        let process = fs::canonicalize(process_path(current).unwrap()).unwrap();
        assert!(same_path(&process, &fs::canonicalize(&executable).unwrap()).unwrap());
        assert!(
            find_process(std::slice::from_ref(&executable), 0)
                .unwrap()
                .is_some()
        );
        assert_ne!(find_process(&[executable], current).unwrap(), Some(current));
    }

    #[test]
    fn moves_past_a_process_that_exits_during_the_check() {
        let executable = std::env::current_exe().unwrap();
        let mut inspected = Vec::new();
        let found = find_process_with(std::slice::from_ref(&executable), 0, |pid| {
            assert!(
                !inspected.contains(&pid),
                "process {pid} was inspected twice"
            );
            inspected.push(pid);
            Err(io::Error::from_raw_os_error(
                windows_sys::Win32::Foundation::ERROR_INVALID_PARAMETER.cast_signed(),
            ))
        })
        .unwrap();
        assert_eq!(found, None);
        assert!(inspected.contains(&std::process::id()));
    }

    #[test]
    fn missing_package_paths_fail_the_check() {
        let missing =
            std::env::temp_dir().join(format!("goldfinch-missing-process-{}", std::process::id()));
        let error = find_process(std::slice::from_ref(&missing), 0).unwrap_err();
        let message = error.to_string();
        assert!(message.contains(&missing.display().to_string()));
        assert!(message.contains("retry"));
    }
}
