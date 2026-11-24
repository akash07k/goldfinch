use crate::attachment_file::{self, AttachmentFile};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    path::Path,
    ptr,
};
use windows_sys::Win32::{
    System::{
        DataExchange::{
            CloseClipboard, GetClipboardData, GetClipboardSequenceNumber,
            IsClipboardFormatAvailable, OpenClipboard,
        },
        Ole::CF_HDROP,
    },
    UI::Shell::{DragQueryFileW, HDROP},
};

struct OpenClipboardGuard;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFile {
    #[serde(flatten)]
    file: AttachmentFile,
    digest: Option<String>,
    comparison_error: Option<String>,
}

impl Drop for OpenClipboardGuard {
    fn drop(&mut self) {
        if unsafe { CloseClipboard() } == 0 {
            log::error!("Cannot close the clipboard: {}", io::Error::last_os_error());
        }
    }
}

fn file_paths(drop: HDROP) -> Result<Vec<String>, String> {
    let count = unsafe { DragQueryFileW(drop, u32::MAX, ptr::null_mut(), 0) };
    if count == 0 {
        return Err("The clipboard file list is empty or invalid.".into());
    }
    let mut paths = Vec::new();
    for index in 0..count {
        let length = unsafe { DragQueryFileW(drop, index, ptr::null_mut(), 0) };
        if length == 0 || length >= 32767 {
            return Err("Cannot read a clipboard file path.".into());
        }
        let mut path = vec![0u16; length as usize + 1];
        let copied = unsafe { DragQueryFileW(drop, index, path.as_mut_ptr(), length + 1) };
        if copied != length {
            return Err("Cannot read a complete clipboard file path.".into());
        }
        paths.push(
            String::from_utf16(&path[..length as usize])
                .map_err(|_| "A clipboard file path is not valid Unicode.".to_owned())?,
        );
    }
    Ok(paths)
}

fn digest_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Not a file"));
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn describe_files(paths: Vec<String>, names: &[String]) -> Vec<ClipboardFile> {
    paths
        .into_iter()
        .map(|path| {
            let matches = Path::new(&path)
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    names
                        .iter()
                        .any(|candidate| candidate.to_lowercase() == name.to_lowercase())
                });
            let mut result = ClipboardFile {
                file: attachment_file::describe(path),
                digest: None,
                comparison_error: None,
            };
            if matches {
                match digest_file(Path::new(&result.file.path)) {
                    Ok(digest) => result.digest = Some(digest),
                    Err(error) => result.comparison_error = Some(error.to_string()),
                }
            }
            result
        })
        .collect()
}

pub fn files(names: &[String]) -> Result<Vec<ClipboardFile>, String> {
    let sequence = unsafe { GetClipboardSequenceNumber() };
    if unsafe { IsClipboardFormatAvailable(CF_HDROP as u32) } == 0 {
        return Ok(Vec::new());
    }
    if unsafe { OpenClipboard(ptr::null_mut()) } == 0 {
        return Err(format!(
            "Cannot open the clipboard: {}",
            io::Error::last_os_error()
        ));
    }
    let _clipboard = OpenClipboardGuard;
    if unsafe { GetClipboardSequenceNumber() } != sequence
        || unsafe { IsClipboardFormatAvailable(CF_HDROP as u32) } == 0
    {
        return Err("The clipboard changed while pasting files.".into());
    }
    let handle = unsafe { GetClipboardData(CF_HDROP as u32) };
    if handle.is_null() {
        return Err(format!(
            "Cannot read clipboard files: {}",
            io::Error::last_os_error()
        ));
    }
    let paths = file_paths(handle)?;
    drop(_clipboard);
    Ok(describe_files(paths, names))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{GlobalFree, POINT},
        System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
        UI::Shell::DROPFILES,
    };

    #[test]
    fn reads_multiple_unicode_paths_from_a_drop_handle() {
        let names = ["C:\\project\\one.txt", "C:\\project\\\u{65e5}\u{672c}.png"];
        let mut wide = names
            .iter()
            .flat_map(|name| name.encode_utf16().chain([0]))
            .collect::<Vec<_>>();
        wide.push(0);
        let header = DROPFILES {
            pFiles: std::mem::size_of::<DROPFILES>() as u32,
            pt: POINT { x: 0, y: 0 },
            fNC: 0,
            fWide: 1,
        };
        unsafe {
            let bytes = std::mem::size_of::<DROPFILES>() + wide.len() * 2;
            let handle = GlobalAlloc(GMEM_MOVEABLE, bytes);
            assert!(!handle.is_null());
            let memory = GlobalLock(handle).cast::<u8>();
            assert!(!memory.is_null());
            memory.cast::<DROPFILES>().write(header);
            ptr::copy_nonoverlapping(
                wide.as_ptr().cast::<u8>(),
                memory.add(std::mem::size_of::<DROPFILES>()),
                wide.len() * 2,
            );
            GlobalUnlock(handle);
            let result = file_paths(handle);
            GlobalFree(handle);
            assert_eq!(result.unwrap(), names);
        }
    }

    #[test]
    fn hashes_only_matching_files_and_reports_comparison_failures() {
        use std::{fs, io::Write};
        let name = format!("goldfinch-clipboard-hash-{}.txt", std::process::id());
        let fixture = std::env::temp_dir().join(&name);
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&fixture)
            .unwrap();
        file.write_all(b"abc").unwrap();
        drop(file);
        let missing = fixture.join("missing");
        let paths = vec![
            fixture.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
        ];
        let result = describe_files(paths, &[name.clone(), "missing".into()]);
        fs::remove_file(&fixture).unwrap();
        assert_eq!(
            result[0].digest.as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        assert!(result[0].comparison_error.is_none());
        assert!(result[1].digest.is_none());
        assert!(result[1].comparison_error.is_some());
        assert!(
            describe_files(vec![fixture.to_string_lossy().into_owned()], &[])[0]
                .digest
                .is_none()
        );
    }
}
