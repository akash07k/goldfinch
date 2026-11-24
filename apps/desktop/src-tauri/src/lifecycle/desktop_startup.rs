use std::{error::Error, io, ptr, time::Duration};

use tauri::{
    AppHandle, Manager, WebviewWindowBuilder, WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    utils::config::WindowConfig,
    webview::PageLoadEvent,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetLastActivePopup, IDCANCEL, IDNO, IDOK, IDYES, IsWindowVisible, MB_DEFBUTTON2, MB_ICONERROR,
    MB_ICONWARNING, MB_OK, MB_OKCANCEL, MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
    SetForegroundWindow,
};

use crate::{
    bootstrap::{self, Bootstrap},
    control_message::QuitSession,
    draft_quit::AttachmentDraft,
    frontend,
    startup_owner::{self, OWNER_NAME, StartupOwner, WINDOW_MARKER},
    startup_state::StartupPhase,
    window_owner,
};

const OWNERSHIP_WAIT: Duration = Duration::from_secs(10);
const SHOW_WAIT: Duration = Duration::from_secs(2);

pub fn run() -> Result<(), Box<dyn Error>> {
    let _owner = match startup_owner::acquire(OWNER_NAME, WINDOW_MARKER, OWNERSHIP_WAIT)? {
        StartupOwner::Owner(owner) => owner,
        StartupOwner::Existing(window) => {
            window_owner::show_and_focus(window, SHOW_WAIT)?;
            return Ok(());
        }
    };

    let mut context = tauri::generate_context!();
    let config = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main")
        .ok_or_else(|| io::Error::other("The main window is not configured"))?;
    let main_window = config.clone();
    config.create = false;

    tauri::Builder::default()
        .manage(Bootstrap::new(OWNER_NAME.into()))
        .plugin(tauri_plugin_dialog::init())
        .plugin(frontend::plugin())
        .invoke_handler(tauri::generate_handler![
            bootstrap::bootstrap_initialize,
            bootstrap::bootstrap_snapshot,
            bootstrap::bootstrap_open_frontend,
            bootstrap::bootstrap_retry,
            bootstrap::bootstrap_quit,
            bootstrap::bootstrap_force_quit,
            bootstrap::bootstrap_draft_quit_reply,
            bootstrap::bootstrap_cancel_quit,
            bootstrap::bootstrap_open_logs,
            bootstrap::bootstrap_open_settings,
        ])
        .on_window_event(close_to_tray)
        .setup(move |app| {
            if let Err(error) = create_owner_window(app, &main_window, WINDOW_MARKER)
                .and_then(|()| create_tray(app))
            {
                report_failure(&error.to_string());
                app.handle().exit(1);
            }
            Ok(())
        })
        .run(context)?;
    Ok(())
}

pub fn close_to_tray(window: &tauri::Window, event: &WindowEvent) {
    if window.label() == "main"
        && matches!(event, WindowEvent::Focused(true))
        && let Some(bootstrap) = window.try_state::<Bootstrap>()
        && let Err(error) = bootstrap.feedback().focus_gained(|| {
            let hwnd = window
                .hwnd()
                .map_err(|error| io::Error::other(error.to_string()))?;
            Ok(window_owner::is_foreground(hwnd.0 as isize))
        })
    {
        report_failure(&format!("Cannot resume generation sound: {error}"));
    }
    if window.label() == "main"
        && matches!(event, WindowEvent::Focused(false))
        && let Some(bootstrap) = window.try_state::<Bootstrap>()
        && let Err(error) = bootstrap.feedback().focus_lost()
    {
        report_failure(&format!("Cannot transfer foreground feedback: {error}"));
    }
    if window.label() == "main"
        && let WindowEvent::CloseRequested { api, .. } = event
    {
        api.prevent_close();
        if let Some(bootstrap) = window.try_state::<Bootstrap>() {
            match bootstrap.deletion_active() {
                Ok(true) => {
                    if let Err(error) = show_main(window.app_handle()) {
                        report_failure(&format!("Cannot show the deletion warning: {error}"));
                    }
                    return;
                }
                Err(error) => {
                    report_failure(&error.to_string());
                    return;
                }
                Ok(false) => {}
            }
        }
        if let Err(error) = window.hide() {
            report_failure(&format!("Cannot hide the window: {error}"));
        } else if let Some(bootstrap) = window.try_state::<Bootstrap>()
            && let Err(error) = bootstrap.feedback().focus_lost()
        {
            report_failure(&format!("Cannot transfer foreground feedback: {error}"));
        }
    }
}

pub fn create_tray(app: &tauri::App) -> Result<(), Box<dyn Error>> {
    let show = MenuItem::with_id(app, "show", "Show Goldfinch", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Goldfinch", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| io::Error::other("The application tray icon is missing"))?;
    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Goldfinch")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Err(error) = show_main(app) {
                    report_failure(&error.to_string());
                }
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

fn request_quit(app: &AppHandle) {
    if let Err(error) = bootstrap::request_quit(app.clone(), app.state()) {
        show_shutdown_failure(app);
        report_failure(&error);
    }
}

pub fn show_main(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    window.show()?;
    window.unminimize()?;
    if let Some(bootstrap) = app.try_state::<Bootstrap>()
        && bootstrap.deletion_active()?
    {
        let owner = window.hwnd()?.0 as _;
        let popup = unsafe { GetLastActivePopup(owner) };
        if popup != owner && unsafe { IsWindowVisible(popup) } != 0 {
            if unsafe { SetForegroundWindow(popup) } == 0 {
                return Err(io::Error::other("Cannot focus the deletion warning").into());
            }
            return Ok(());
        }
    }
    window.set_focus()?;
    Ok(())
}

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
            sessions.len() as u64 + u64::from(omitted.sessions),
            sessions.iter().filter(|session| session.queued).count() as u64
                + u64::from(omitted.queued),
            omitted.queued
        )
    });
    format!(
        "Conversations have work or pending messages:\n\n{details}{summary}\n\nPending questions and their drafts will not be restored after quit, including questions that arrive before shutdown.\n\nQuit Goldfinch and stop this work?"
    )
}

pub fn confirm_active_quit(
    app: &AppHandle,
    sessions: &[QuitSession],
    omitted: Option<&crate::control_message::QuitOmitted>,
) -> io::Result<bool> {
    confirm_quit_warning(app, &active_quit_message(sessions, omitted))
}

pub fn confirm_pending_deletion_quit(app: &AppHandle) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        "A session deletion is still waiting for extension cleanup. Goldfinch will not delete the session as part of a dismissed or interrupted operation. Continuing attempts normal shutdown; force quitting could interrupt cleanup and other backend work, including credential writes.\n\nContinue quitting?",
    )
}

pub fn confirm_connected_frontends_quit(app: &AppHandle, count: u32) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        &format!(
            "{count} other frontend(s) are connected to the Local backend. Quitting will disconnect them and stop its conversations. Saved drafts remain on each frontend's device; unsaved drafts and attachments may be lost.\n\nContinue quitting?"
        ),
    )
}

pub fn confirm_unchecked_local_drafts_quit(app: &AppHandle) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        "The frontend is unavailable, so unsaved drafts and attachments cannot be checked or saved. Saved drafts remain on this device.\n\nContinue quitting?",
    )
}

pub fn confirm_draft_quit(app: &AppHandle, at_risk: u32) -> io::Result<bool> {
    confirm_quit_warning(
        app,
        &format!(
            "{at_risk} other unsent draft(s) may not be restored after restart. Only the most recently visited unsent draft is guaranteed to be restored.\n\nQuit Goldfinch anyway?"
        ),
    )
}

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
    match unsafe {
        MessageBoxW(
            hwnd.0 as _,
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

pub fn confirm_unresponsive_quit(app: &AppHandle) -> io::Result<bool> {
    confirm_force_quit(
        app,
        "The backend did not answer the Quit check. Force quitting may lose unsaved data and active work. It may also interrupt extension cleanup, other backend work and pending credential writes.\n\nForce quit Goldfinch? Choose No to keep it open.",
    )
}

pub fn confirm_unresponsive_settlement(app: &AppHandle) -> io::Result<bool> {
    confirm_force_quit(
        app,
        "The pending send or draft check did not finish. Force quitting may lose unsaved data and active work. It may also interrupt extension cleanup, other backend work and pending credential writes.\n\nForce quit Goldfinch? Choose No to keep it open.",
    )
}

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
    match unsafe {
        MessageBoxW(
            hwnd.0 as _,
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

pub fn show_bootstrap(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let url = window.url()?;
    if url.origin().ascii_serialization() != "http://tauri.localhost"
        || url.path() != "/bootstrap.html"
    {
        window.navigate("http://tauri.localhost/bootstrap.html".parse()?)?;
    }
    Ok(())
}

pub fn allow_navigation(app: &AppHandle, url: &tauri::Url) -> bool {
    let origin = url.origin().ascii_serialization();
    if origin == "http://tauri.localhost" {
        return true;
    }
    match app.state::<Bootstrap>().snapshot() {
        Ok(snapshot) => {
            snapshot.phase == StartupPhase::Ready && snapshot.endpoint.as_deref() == Some(&origin)
        }
        Err(error) => {
            eprintln!("Cannot authorize frontend navigation: {error}");
            false
        }
    }
}

pub fn show_shutdown_failure(app: &AppHandle) {
    if let Err(error) = show_main(app) {
        report_failure(&format!("Cannot show the shutdown failure: {error}"));
    }
}

pub fn create_owner_window(
    app: &tauri::App,
    config: &WindowConfig,
    marker: &str,
) -> Result<(), Box<dyn Error>> {
    let handle = app.handle().clone();
    let window = WebviewWindowBuilder::from_config(app, config)?
        .on_navigation(move |url| {
            if !allow_navigation(&handle, url) {
                return false;
            }
            let Some(bootstrap) = handle.try_state::<Bootstrap>() else {
                return true;
            };
            if let Err(error) = bootstrap.deletion_navigation_started() {
                log::error!("Cannot coordinate navigation: {error}");
                return false;
            }
            if let Err(error) = bootstrap.feedback().disconnect_current() {
                log::error!("Cannot disconnect foreground feedback: {error}");
                if let Err(release) = bootstrap.deletion_navigation_finished() {
                    log::error!("Cannot release navigation coordination: {release}");
                }
                return false;
            }
            if let Err(error) = bootstrap.feedback().reset_sequence_document() {
                log::error!("Cannot reset foreground history sequence: {error}");
                if let Err(release) = bootstrap.deletion_navigation_finished() {
                    log::error!("Cannot release navigation coordination: {release}");
                }
                return false;
            }
            frontend::reset_feedback_sequence();
            true
        })
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Finished
                && let Some(bootstrap) = window.try_state::<Bootstrap>()
                && let Err(error) = bootstrap.deletion_navigation_finished()
            {
                log::error!("Cannot finish navigation coordination: {error}");
            }
        })
        .on_document_title_changed(|window, title| {
            if let Err(error) = window.set_title(&title) {
                log::error!("Cannot update the window title: {error}");
            }
        })
        .build()?;
    let hwnd = window.hwnd()?.0 as isize;
    let show_handle = app.handle().clone();
    let quit_handle = app.handle().clone();
    window_owner::mark_until_destroyed(
        hwnd,
        marker,
        move || {
            if let Err(error) = show_main(&show_handle) {
                report_failure(&error.to_string());
            }
        },
        move || request_quit(&quit_handle),
    )?;
    Ok(())
}

pub fn report_failure(detail: &str) {
    let message: Vec<u16> = format!("Goldfinch encountered an error.\n\n{detail}")
        .encode_utf16()
        .chain([0])
        .collect();
    let title: Vec<u16> = "Goldfinch".encode_utf16().chain([0]).collect();
    if unsafe {
        MessageBoxW(
            ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        )
    } == 0
    {
        eprintln!("Goldfinch encountered an error: {detail}");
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
