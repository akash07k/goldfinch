use std::io;

use tauri::{AppHandle, Manager};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IDCANCEL, IDNO, IDOK, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_OKCANCEL, MB_SETFOREGROUND,
    MB_YESNO, MessageBoxW,
};

use crate::{control_message::QuitSession, draft_quit::AttachmentDraft};

use super::show_main;

/// Describes active sessions and any omitted sessions before quitting.
///
/// # Panics
///
/// Panics if a session count cannot fit in a `u64`; Windows supports at most 64-bit counts.
pub fn active_quit_message(
    sessions: &[QuitSession],
    omitted: Option<&crate::control_message::QuitOmitted>,
) -> String {
    let details = sessions
        .iter()
        .map(|session| {
            let name = session.name.as_deref().unwrap_or("New session");
            let queued = if session.queued {
                "\nPending queued or recalled messages may be lost."
            } else {
                ""
            };
            format!(
                "{name}\nFolder: {}\nSession: {}{queued}",
                session.cwd, session.session_id
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let summary = omitted.map_or_else(String::new, |omitted| {
        format!(
            "\n\nShowing {} of {} sessions. {} session(s) have queued or recalled messages, including {} omitted session(s).",
            sessions.len(),
            u64::try_from(sessions.len()).expect("Windows session counts fit in u64")
                + u64::from(omitted.sessions),
            u64::try_from(sessions.iter().filter(|session| session.queued).count())
                .expect("Windows session counts fit in u64")
                + u64::from(omitted.queued),
            omitted.queued
        )
    });
    format!(
        "Conversations have work or pending messages:\n\n{details}{summary}\n\nPending questions and their drafts will not be restored after quit, including questions that arrive before shutdown.\n\nQuit Goldfinch and stop this work?"
    )
}

/// Asks whether to quit despite active sessions.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_active_quit(
    app: &AppHandle,
    sessions: &[QuitSession],
    omitted: Option<&crate::control_message::QuitOmitted>,
) -> io::Result<bool> {
    confirm_quit_warning(app, &active_quit_message(sessions, omitted))
}

/// Asks whether to quit while a deletion is pending.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_pending_deletion_quit(app: &AppHandle) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        "A session deletion is still waiting for extension cleanup. Goldfinch will not delete the session as part of a dismissed or interrupted operation. Continuing attempts normal shutdown; force quitting could interrupt cleanup and other backend work, including credential writes.\n\nContinue quitting?",
    )
}

/// Asks whether to disconnect other frontends by quitting.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_connected_frontends_quit(app: &AppHandle, count: u32) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        &format!(
            "{count} other frontend(s) are connected to the Local backend. Quitting will disconnect them and stop its conversations. Saved drafts remain on each frontend's device; unsaved drafts and attachments may be lost.\n\nContinue quitting?"
        ),
    )
}

/// Asks whether to quit without checking local drafts.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_unchecked_local_drafts_quit(app: &AppHandle) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        "The frontend is unavailable, so unsaved drafts and attachments cannot be checked or saved. Saved drafts remain on this device.\n\nContinue quitting?",
    )
}

/// Asks whether to quit despite unsent drafts at risk.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_draft_quit(app: &AppHandle, at_risk: u32) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        &format!(
            "{at_risk} other unsent draft(s) may not be restored after restart. Only the most recently visited unsent draft is guaranteed to be restored.\n\nQuit Goldfinch anyway?"
        ),
    )
}

/// Asks whether to quit when local drafts may require manual recovery.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_local_draft_quit(app: &AppHandle, count: u32) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        &format!(
            "{count} locally saved draft(s) may need manual recovery after restart. Their text remains on this device, but attachments are not saved.\n\nQuit Goldfinch anyway?"
        ),
    )
}

fn attachment_quit_message(drafts: &[AttachmentDraft]) -> String {
    let details = drafts
        .iter()
        .map(|draft| {
            format!(
                "Folder: {}\nSession: {}\nAttachments: {}",
                draft.cwd, draft.session_file, draft.count
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    format!(
        "Unsent attachments in these sessions will be lost:\n\n{details}\n\nQuit Goldfinch anyway?"
    )
}

/// Asks whether to quit despite unsent attachments.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_attachment_quit(app: &AppHandle, drafts: &[AttachmentDraft]) -> io::Result<bool> {
    confirm_quit_warning(app, &attachment_quit_message(drafts))
}

fn confirm_quit_warning(app: &AppHandle, message: &str) -> io::Result<bool> {
    show_main(app)
        .map_err(|error| io::Error::other(format!("Cannot show Quit confirmation: {error}")))?;
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let hwnd = window
        .hwnd()
        .map_err(|error| io::Error::other(error.to_string()))?;
    let message: Vec<u16> = message.encode_utf16().chain([0]).collect();
    let title: Vec<u16> = "Quit Goldfinch?".encode_utf16().chain([0]).collect();
    // SAFETY: The handle is owned by the live window; both UTF-16 strings are NUL-terminated.
    match unsafe {
        MessageBoxW(
            hwnd.0.cast(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        )
    } {
        IDOK => Ok(true),
        IDCANCEL => Ok(false),
        _ => Err(io::Error::other("Cannot show the Quit confirmation.")),
    }
}

/// Asks whether to force quit when the backend does not answer.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_unresponsive_quit(app: &AppHandle) -> io::Result<bool> {
    confirm_force_quit(
        app,
        "The backend did not answer the Quit check. Force quitting may lose unsaved data and active work. It may also interrupt extension cleanup, other backend work and pending credential writes.\n\nForce quit Goldfinch? Choose No to keep it open.",
    )
}

/// Asks whether to force quit when a send or draft check does not finish.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_unresponsive_settlement(app: &AppHandle) -> io::Result<bool> {
    confirm_force_quit(
        app,
        "The pending send or draft check did not finish. Force quitting may lose unsaved data and active work. It may also interrupt extension cleanup, other backend work and pending credential writes.\n\nForce quit Goldfinch? Choose No to keep it open.",
    )
}

/// Asks whether to force quit after shutdown stalls.
///
/// # Errors
///
/// Returns an error if the confirmation cannot be displayed.
pub fn confirm_stalled_shutdown_force(app: &AppHandle) -> io::Result<bool> {
    confirm_force_quit(
        app,
        "The backend has not finished shutting down. Force quitting may lose unsaved data and active work, and may interrupt extension cleanup, other backend work and pending credential writes. This is not a clean shutdown.\n\nForce quit Goldfinch? Choose No to keep waiting.",
    )
}

fn confirm_force_quit(app: &AppHandle, message: &str) -> io::Result<bool> {
    show_main(app)
        .map_err(|error| io::Error::other(format!("Cannot show Quit recovery: {error}")))?;
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let hwnd = window
        .hwnd()
        .map_err(|error| io::Error::other(error.to_string()))?;
    let message: Vec<u16> = message.encode_utf16().chain([0]).collect();
    let title: Vec<u16> = "Force quit Goldfinch?".encode_utf16().chain([0]).collect();
    // SAFETY: The handle is owned by the live window; both UTF-16 strings are NUL-terminated.
    match unsafe {
        MessageBoxW(
            hwnd.0.cast(),
            message.as_ptr(),
            title.as_ptr(),
            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        )
    } {
        IDYES => Ok(true),
        IDNO => Ok(false),
        _ => Err(io::Error::other("Cannot show Quit recovery.")),
    }
}

#[cfg(test)]
mod attachment_quit_tests {
    use super::*;

    #[test]
    fn warns_about_pending_and_late_questions() {
        let sessions = vec![QuitSession {
            session_id: "one".into(),
            cwd: "C:\\project".into(),
            name: None,
            queued: false,
        }];
        let message = active_quit_message(&sessions, None);
        assert!(message.contains("Pending questions and their drafts will not be restored"));
        assert!(message.contains("questions that arrive before shutdown"));
    }

    #[test]
    fn identifies_each_session_with_unsent_attachments() {
        let drafts = vec![
            AttachmentDraft {
                cwd: "C:\\one".into(),
                session_file: "C:\\one.jsonl".into(),
                count: 1,
            },
            AttachmentDraft {
                cwd: "C:\\two".into(),
                session_file: "C:\\two.jsonl".into(),
                count: 2,
            },
        ];
        let message = attachment_quit_message(&drafts);
        assert!(message.contains("C:\\one.jsonl\nAttachments: 1"));
        assert!(message.contains("C:\\two.jsonl\nAttachments: 2"));
        assert!(message.contains("will be lost"));
    }
}
