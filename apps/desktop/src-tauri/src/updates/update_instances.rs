use std::{
    ffi::OsString,
    fs, io,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
};

use windows_sys::Win32::{
    Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
    Globalization::{CSTR_EQUAL, CompareStringOrdinal},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
        Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW},
    },
};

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

fn same_path(left: &Path, right: &Path) -> io::Result<bool> {
    let left: Vec<u16> = left.as_os_str().encode_wide().collect();
    let right: Vec<u16> = right.as_os_str().encode_wide().collect();
    let left_len = i32::try_from(left.len())
        .map_err(|_| io::Error::other("Process path is too long to compare"))?;
    let right_len = i32::try_from(right.len())
        .map_err(|_| io::Error::other("Package path is too long to compare"))?;
    let result =
        unsafe { CompareStringOrdinal(left.as_ptr(), left_len, right.as_ptr(), right_len, 1) };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(result == CSTR_EQUAL)
    }
}

fn process_path(pid: u32) -> io::Result<PathBuf> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    if unsafe {
        QueryFullProcessImageNameW(
            std::os::windows::io::AsRawHandle::as_raw_handle(&handle),
            0,
            buffer.as_mut_ptr(),
            &mut len,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len as usize])))
}

fn find_process(paths: &[PathBuf], exclude_pid: u32) -> io::Result<Option<u32>> {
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
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
    let handle = std::os::windows::io::AsRawHandle::as_raw_handle(&snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut has_entry = unsafe { Process32FirstW(handle, &mut entry) };
    loop {
        if has_entry == 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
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
            let image = fs::canonicalize(process_path(entry.th32ProcessID)?)?;
            for path in &paths {
                if same_path(&image, path)? {
                    return Ok(Some(entry.th32ProcessID));
                }
            }
        }
        has_entry = unsafe { Process32NextW(handle, &mut entry) };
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
        time::Duration,
    };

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
        let executable = std::env::current_exe().unwrap();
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
            find_process(&[executable], std::process::id()).unwrap(),
            Some(child.0.id())
        );
        child.0.stdin.as_mut().unwrap().write_all(&[1]).unwrap();
        assert!(child.0.wait().unwrap().success());
        reader.join().unwrap();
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
    fn missing_package_paths_fail_the_check() {
        let missing =
            std::env::temp_dir().join(format!("goldfinch-missing-process-{}", std::process::id()));
        let error = find_process(std::slice::from_ref(&missing), 0).unwrap_err();
        let message = error.to_string();
        assert!(message.contains(&missing.display().to_string()));
        assert!(message.contains("retry"));
    }
}
