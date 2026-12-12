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

/// A clipboard file and any digest needed for comparison with existing names.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFile {
    #[serde(flatten)]
    file: AttachmentFile,
    digest: Option<String>,
    comparison_error: Option<String>,
}

impl Drop for OpenClipboardGuard {
    fn drop(&mut self) {
        // SAFETY: This guard is created only after OpenClipboard succeeds on this thread.
        if unsafe { CloseClipboard() } == 0 {
            log::error!("Cannot close the clipboard: {}", io::Error::last_os_error());
        }
    }
}

fn file_paths(drop: HDROP) -> Result<Vec<String>, String> {
    // SAFETY: The caller supplies a live CF_HDROP handle while the clipboard is open.
    let count = unsafe { DragQueryFileW(drop, u32::MAX, ptr::null_mut(), 0) };
    if count == 0 {
        return Err("The clipboard file list is empty or invalid.".into());
    }
    let mut paths = Vec::new();
    for index in 0..count {
        // SAFETY: The handle remains live and the null buffer requests the path length.
        let length = unsafe { DragQueryFileW(drop, index, ptr::null_mut(), 0) };
        if length == 0 || length >= 32767 {
            return Err("Cannot read a clipboard file path.".into());
        }
        let length_usize =
            usize::try_from(length).map_err(|_| "Cannot read a clipboard file path.".to_owned())?;
        let mut path = vec![0u16; length_usize + 1];
        // SAFETY: The handle remains live and path has length + 1 writable UTF-16 units.
        let copied = unsafe { DragQueryFileW(drop, index, path.as_mut_ptr(), length + 1) };
        if copied != length {
            return Err("Cannot read a complete clipboard file path.".into());
        }
        paths.push(
            String::from_utf16(&path[..length_usize])
                .map_err(|_| "A clipboard file path is not valid Unicode.".to_owned())?,
        );
    }
    Ok(paths)
}

fn digest_file(path: &Path) -> io::Result<String> {
    const HEX: &[u8; 16] = b"0123456789abcdef";

    let mut file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Not a file"));
    }
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 65536];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    let digest = hash.finalize();
    let mut result = String::with_capacity(digest.len() * 2);
    for byte in digest {
        result.push(char::from(HEX[usize::from(byte >> 4)]));
        result.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    Ok(result)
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

/// Reads clipboard file paths and hashes files whose names match existing entries.
///
/// # Errors
///
/// Returns an error if the clipboard changes or its file list cannot be read.
pub fn files(names: &[String]) -> Result<Vec<ClipboardFile>, String> {
    // SAFETY: Reading the clipboard sequence requires no pointers or owned handles.
    let sequence = unsafe { GetClipboardSequenceNumber() };
    // SAFETY: The clipboard format identifier is passed by value.
    if unsafe { IsClipboardFormatAvailable(u32::from(CF_HDROP)) } == 0 {
        return Ok(Vec::new());
    }
    // SAFETY: A null owner associates the open clipboard with the current task.
    if unsafe { OpenClipboard(ptr::null_mut()) } == 0 {
        return Err(format!(
            "Cannot open the clipboard: {}",
            io::Error::last_os_error()
        ));
    }
    let clipboard = OpenClipboardGuard;
    // SAFETY: The sequence and format queries take no pointers.
    if unsafe { GetClipboardSequenceNumber() } != sequence
        // SAFETY: The clipboard format identifier is passed by value.
        || unsafe { IsClipboardFormatAvailable(u32::from(CF_HDROP)) } == 0
    {
        return Err("The clipboard changed while pasting files.".into());
    }
    // SAFETY: The clipboard is open and the requested format was checked above.
    let handle = unsafe { GetClipboardData(u32::from(CF_HDROP)) };
    if handle.is_null() {
        return Err(format!(
            "Cannot read clipboard files: {}",
            io::Error::last_os_error()
        ));
    }
    let paths = file_paths(handle)?;
    drop(clipboard);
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
            pFiles: u32::try_from(std::mem::size_of::<DROPFILES>())
                .expect("drop header size must fit in u32"),
            pt: POINT { x: 0, y: 0 },
            fNC: 0,
            fWide: 1,
        };
        let bytes = std::mem::size_of::<DROPFILES>() + wide.len() * 2;
        // SAFETY: GlobalAlloc accepts the requested byte size and allocation flags.
        let handle = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes) };
        assert!(!handle.is_null());
        // SAFETY: The handle refers to the allocated movable memory.
        let memory = unsafe { GlobalLock(handle) }.cast::<u8>();
        assert!(!memory.is_null());
        // SAFETY: GlobalAlloc supplies suitably aligned memory large enough for the header.
        unsafe { memory.cast::<DROPFILES>().write(header) };
        // SAFETY: The header offset is within the allocated block.
        let destination = unsafe { memory.add(std::mem::size_of::<DROPFILES>()) };
        // SAFETY: The source and destination are disjoint and the allocation includes all path bytes.
        unsafe {
            ptr::copy_nonoverlapping(wide.as_ptr().cast::<u8>(), destination, wide.len() * 2);
        }
        // SAFETY: The handle was locked once above.
        unsafe { GlobalUnlock(handle) };
        let result = file_paths(handle);
        // SAFETY: The allocation is unlocked and no longer needed.
        unsafe { GlobalFree(handle) };
        assert_eq!(result.unwrap(), names);
    }

    #[test]
    fn hashes_only_matching_files_and_reports_comparison_failures() {
        use std::{fs, io::Write};
        let name = format!("goldfinch-clipboard-hash-{}.txt", std::process::id());
        let fixture = crate::test_temp::root().join(&name);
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
        let result = describe_files(paths, &[name, "missing".into()]);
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
