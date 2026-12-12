use std::{cell::RefCell, os::windows::ffi::OsStrExt, path::Path, rc::Rc};

use windows::{
    Win32::{
        Foundation::{HWND, S_OK},
        System::Com::{
            CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
        },
        UI::Shell::{
            COPYENGINE_E_USER_CANCELLED, COPYENGINE_S_DONT_PROCESS_CHILDREN,
            COPYENGINE_S_USER_IGNORED, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING,
            FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FileOperation, IFileOperation,
            IFileOperationProgressSink, IShellItem, SHCreateItemFromParsingName,
        },
    },
    core::{HRESULT, PCWSTR},
};
use windows_legacy as windows;

/// The result of a Windows shell deletion.
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable"
)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RecycleOutcome {
    /// The item was moved to the Recycle Bin.
    Recycled,
    /// The item was permanently deleted.
    PermanentlyDeleted,
    /// The operation was canceled or aborted.
    CanceledOrAborted,
}

/// Describes the deletion outcome and any associated warnings.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleReport {
    /// The outcome reported by the shell.
    pub outcome: RecycleOutcome,
    /// Additional shell warnings, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    /// An error from subsequent cleanup, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cleanup_error: Option<String>,
}

type DeleteResult = Rc<RefCell<Option<(HRESULT, Option<IShellItem>)>>>;

#[expect(
    clippy::inline_always,
    clippy::ref_as_ptr,
    reason = "The Windows implement macro generates these COM interface conversions"
)]
mod delete_sink {
    use super::{DeleteResult, HRESULT, IFileOperationProgressSink, IShellItem, PCWSTR, windows};
    use windows::Win32::UI::Shell::IFileOperationProgressSink_Impl;
    use windows::core::{Ref, implement};

    #[implement(IFileOperationProgressSink)]
    pub(super) struct DeleteSink {
        pub(super) result: DeleteResult,
    }

    impl IFileOperationProgressSink_Impl for DeleteSink_Impl {
        fn StartOperations(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn FinishOperations(&self, _: HRESULT) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreRenameItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostRenameItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreMoveItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostMoveItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreCopyItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostCopyItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PreDeleteItem(&self, _: u32, _: Ref<'_, IShellItem>) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostDeleteItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            result: HRESULT,
            recycled: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            *self.result.borrow_mut() = Some((result, recycled.as_ref().cloned()));
            Ok(())
        }
        fn PreNewItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn PostNewItem(
            &self,
            _: u32,
            _: Ref<'_, IShellItem>,
            _: &PCWSTR,
            _: &PCWSTR,
            _: u32,
            _: HRESULT,
            _: Ref<'_, IShellItem>,
        ) -> windows::core::Result<()> {
            Ok(())
        }
        fn UpdateProgress(&self, _: u32, _: u32) -> windows::core::Result<()> {
            Ok(())
        }
        fn ResetTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn PauseTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
        fn ResumeTimer(&self) -> windows::core::Result<()> {
            Ok(())
        }
    }
}

use delete_sink::DeleteSink;

struct Apartment;

impl Apartment {
    fn initialize() -> windows::core::Result<Self> {
        // SAFETY: Initialization is paired with CoUninitialize by this thread-local guard.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: This guard exists only after a successful initialization on this thread.
        unsafe { CoUninitialize() };
    }
}

/// Requests shell deletion of an absolute path using the supplied owner window.
///
/// # Errors
///
/// Returns an error for invalid input or when the shell cannot confirm the outcome.
pub fn recycle(path: &Path, owner: isize) -> Result<RecycleReport, String> {
    if !path.is_absolute() || owner == 0 {
        return Err("An absolute session path and an owner window are required.".into());
    }
    let _apartment = Apartment::initialize().map_err(|error| error.to_string())?;
    let (outcome, recycled) = recycle_in_apartment(path, owner)?;
    drop(recycled);
    Ok(outcome)
}

fn recycle_in_apartment(
    path: &Path,
    owner: isize,
) -> Result<(RecycleReport, Option<IShellItem>), String> {
    let result: DeleteResult = Rc::default();
    let outcome = {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        if wide[..wide.len() - 1].contains(&0) {
            return Err("The session path contains a null character.".into());
        }
        // SAFETY: The path is NUL-terminated, has no embedded NUL, and remains live for the call.
        let item: IShellItem = unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None) }
            .map_err(|error| error.to_string())?;
        // SAFETY: COM is initialized on this thread and FileOperation identifies the shell class.
        let operation: IFileOperation =
            unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_ALL) }
                .map_err(|error| error.to_string())?;
        let sink: IFileOperationProgressSink = DeleteSink {
            result: Rc::clone(&result),
        }
        .into();
        let owner = HWND(std::ptr::with_exposed_provenance_mut(owner.cast_unsigned()));
        // SAFETY: The COM interface is live and the window handle is passed as an opaque value.
        unsafe { operation.SetOwnerWindow(owner) }.map_err(|error| error.to_string())?;
        // SAFETY: The COM interface is live and the flags are valid shell operation flags.
        unsafe {
            operation.SetOperationFlags(
                FOFX_RECYCLEONDELETE
                    | FOF_WANTNUKEWARNING
                    | FOF_NOERRORUI
                    | FOFX_EARLYFAILURE
                    | FOF_SILENT,
            )
        }
        .map_err(|error| error.to_string())?;
        // SAFETY: The item and sink remain alive throughout the queued operation.
        unsafe { operation.DeleteItem(&item, &sink) }.map_err(|error| error.to_string())?;
        // SAFETY: The operation and its queued item and callback are live on this COM apartment.
        let performed = unsafe { operation.PerformOperations() };
        // SAFETY: The operation remains live after PerformOperations returns.
        let aborted = unsafe { operation.GetAnyOperationsAborted() };
        let aborted = aborted.map(windows::core::BOOL::as_bool);
        let outcome = result.borrow_mut().take();
        let summary = outcome
            .as_ref()
            .map(|(status, recycled)| (*status, recycled.is_some()));
        let classified = classify_outcome(performed, aborted, summary)?;
        (classified, outcome.and_then(|(_, recycled)| recycled))
    };
    Ok(outcome)
}

fn classify_outcome(
    performed: windows::core::Result<()>,
    aborted: windows::core::Result<bool>,
    outcome: Option<(HRESULT, bool)>,
) -> Result<RecycleReport, String> {
    // Shell can report DONT_PROCESS_CHILDREN for a file; the new item identifies recycling.
    if let Some((status, recycled)) = outcome
        && (status == S_OK || status == COPYENGINE_S_DONT_PROCESS_CHILDREN)
    {
        let mut warnings = Vec::new();
        if let Err(error) = &performed {
            warnings.push(format!("Windows operation failed: {error}"));
        }
        if let Err(error) = &aborted {
            warnings.push(format!("Cannot check whether Windows aborted: {error}"));
        }
        return Ok(RecycleReport {
            outcome: if recycled {
                RecycleOutcome::Recycled
            } else {
                RecycleOutcome::PermanentlyDeleted
            },
            warning: (!warnings.is_empty()).then(|| warnings.join("; ")),
            cleanup_error: None,
        });
    }
    let aborted = aborted.map_err(|error| {
        format!("Cannot confirm session deletion; it may have completed: {error}")
    })?;
    let report = |outcome| RecycleReport {
        outcome,
        warning: None,
        cleanup_error: None,
    };
    match (performed, outcome) {
        (Err(error), _) if error.code() == COPYENGINE_E_USER_CANCELLED && aborted => {
            Ok(report(RecycleOutcome::CanceledOrAborted))
        }
        (Err(error), _) => Err(format!(
            "Windows could not confirm session deletion; it may have completed: {error}"
        )),
        (Ok(()), Some((status, _)))
            if status == COPYENGINE_S_USER_IGNORED
                || (status == COPYENGINE_E_USER_CANCELLED && aborted) =>
        {
            Ok(report(RecycleOutcome::CanceledOrAborted))
        }
        (Ok(()), Some((status, _))) if status.is_err() => {
            Err(format!("Windows could not delete the session: {status:?}"))
        }
        (Ok(()), None) if aborted => Ok(report(RecycleOutcome::CanceledOrAborted)),
        (Ok(()), Some((status, recycled))) => Err(format!(
            "Windows reported an unexpected deletion result: {status:?}, recycled item: {recycled}, aborted: {aborted}"
        )),
        (Ok(()), None) => Err("Windows did not report the session deletion outcome.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs, ptr,
        time::{SystemTime, UNIX_EPOCH},
    };
    use windows_legacy::Win32::UI::Shell::FOF_NOCONFIRMATION;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };

    fn fixture() -> (
        std::path::PathBuf,
        std::path::PathBuf,
        windows_sys::Win32::Foundation::HWND,
    ) {
        let name = format!(
            "goldfinch-recycle-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let folder = crate::test_temp::root().join(name);
        fs::create_dir(&folder).unwrap();
        let file = folder.join("session.jsonl");
        fs::write(&file, b"isolated Goldfinch recycling fixture").unwrap();
        let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
        // SAFETY: Both strings are null-terminated and the optional handles are null.
        let window = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                class.as_ptr(),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                0,
                0,
                100,
                100,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        assert!(!window.is_null());
        (folder, file, window)
    }

    #[test]
    fn rejects_missing_owner_and_relative_paths() {
        assert!(recycle(Path::new("relative.jsonl"), 1).is_err());
        assert!(recycle(&std::env::temp_dir().join("session.jsonl"), 0).is_err());
    }

    #[test]
    fn classifies_shell_results_without_hiding_completed_deletions() {
        let canceled = || {
            Err(windows::core::Error::from_hresult(
                COPYENGINE_E_USER_CANCELLED,
            ))
        };
        assert_eq!(
            classify_outcome(canceled(), Ok(true), None)
                .unwrap()
                .outcome,
            RecycleOutcome::CanceledOrAborted
        );
        assert_eq!(
            classify_outcome(
                Ok(()),
                Ok(false),
                Some((COPYENGINE_S_DONT_PROCESS_CHILDREN, true))
            )
            .unwrap()
            .outcome,
            RecycleOutcome::Recycled
        );
        assert_eq!(
            classify_outcome(
                Ok(()),
                Ok(false),
                Some((COPYENGINE_S_DONT_PROCESS_CHILDREN, false))
            )
            .unwrap()
            .outcome,
            RecycleOutcome::PermanentlyDeleted
        );
        let report = classify_outcome(canceled(), Ok(true), Some((S_OK, true))).unwrap();
        assert_eq!(report.outcome, RecycleOutcome::Recycled);
        assert!(report.warning.unwrap().contains("Windows operation failed"));
        let unavailable = Err(windows::core::Error::from_hresult(
            COPYENGINE_E_USER_CANCELLED,
        ));
        let report = classify_outcome(Ok(()), unavailable, Some((S_OK, false))).unwrap();
        assert_eq!(report.outcome, RecycleOutcome::PermanentlyDeleted);
        assert!(report.warning.unwrap().contains("Cannot check"));
        assert!(classify_outcome(Ok(()), Ok(false), None).is_err());
    }

    #[test]
    #[ignore = "Uses the interactive Windows shell and an isolated local fixture"]
    fn recycles_a_local_fixture_and_removes_only_that_recycled_item() {
        let (folder, file, window) = fixture();
        let apartment = Apartment::initialize().unwrap();
        let result = recycle_in_apartment(&file, window.expose_provenance().cast_signed());
        if let Err(error) = &result {
            panic!("Fixture preserved at {}: {error}", folder.display());
        }
        if let Ok((_, Some(item))) = &result {
            // This item was created by this test, not by an unrelated Recycle Bin operation.
            // SAFETY: COM is initialized on this thread and the requested interface matches the class.
            let operation: IFileOperation =
                unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_ALL) }.unwrap();
            // SAFETY: The operation is live and the flags are valid for IFileOperation.
            unsafe {
                operation
                    .SetOperationFlags(
                        FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOFX_EARLYFAILURE,
                    )
                    .unwrap();
            }
            // SAFETY: The item belongs to this test and both COM interfaces are live.
            unsafe {
                operation
                    .DeleteItem(item, None::<&IFileOperationProgressSink>)
                    .unwrap();
            }
            // SAFETY: The live operation contains the deletion queued above.
            unsafe { operation.PerformOperations() }.unwrap();
            // SAFETY: The live operation can report whether processing was aborted.
            let aborted = unsafe { operation.GetAnyOperationsAborted() }.unwrap();
            assert!(!aborted.as_bool());
        }
        if file.exists() {
            fs::remove_file(&file).unwrap();
        }
        fs::remove_dir(&folder).unwrap();
        let outcome = result.unwrap().0.outcome;
        drop(apartment);
        // SAFETY: This thread created the window and has not destroyed it.
        let destroyed = unsafe { DestroyWindow(window) };
        assert_ne!(destroyed, 0);
        assert_eq!(outcome, RecycleOutcome::Recycled);
    }

    #[test]
    #[ignore = "Requires a person to choose No in the Windows warning"]
    fn manual_cancel_unc_warning() {
        manual_unc_warning(WarningChoice::Cancel);
    }

    #[test]
    #[ignore = "Requires a person to confirm permanent deletion of an isolated fixture"]
    fn manual_confirm_unc_warning() {
        manual_unc_warning(WarningChoice::Confirm);
    }

    #[derive(Clone, Copy)]
    enum WarningChoice {
        Cancel,
        Confirm,
    }

    fn manual_unc_warning(choice: WarningChoice) {
        let confirm = matches!(choice, WarningChoice::Confirm);
        let (folder, file, window) = fixture();
        let relative = file
            .strip_prefix(r"C:\")
            .expect("The test requires local C: storage");
        let unc = Path::new(r"\\localhost\C$").join(relative);
        assert!(unc.is_file(), "The existing local UNC share is unavailable");
        eprintln!(
            "Choose {} in the Windows warning for the isolated fixture: {}",
            if confirm { "Yes" } else { "No" },
            file.display()
        );
        let result = recycle(&unc, window.expose_provenance().cast_signed());
        let exists = file.is_file();
        eprintln!("Shell result: {result:?}; fixture exists: {exists}");
        if exists {
            assert_eq!(
                fs::read(&file).unwrap(),
                b"isolated Goldfinch recycling fixture"
            );
            fs::remove_file(&file).unwrap();
        }
        fs::remove_dir(&folder).unwrap();
        // SAFETY: This thread created the window and has not destroyed it.
        let destroyed = unsafe { DestroyWindow(window) };
        assert_ne!(destroyed, 0);
        assert_eq!(
            result.unwrap().outcome,
            if confirm {
                RecycleOutcome::PermanentlyDeleted
            } else {
                RecycleOutcome::CanceledOrAborted
            }
        );
        assert_eq!(exists, !confirm);
    }
}
