use std::{error::Error, io, ptr, time::Duration};

use tauri::{
    AppHandle, Manager, WebviewWindowBuilder, WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    utils::config::WindowConfig,
    webview::{NewWindowResponse, PageLoadEvent},
};
use windows_sys::Win32::UI::{
    Input::KeyboardAndMouse::{MOD_ALT, MOD_NOREPEAT, MOD_SHIFT},
    WindowsAndMessaging::{
        GetLastActivePopup, IDCANCEL, IDOK, IsWindowVisible, MB_DEFBUTTON2, MB_ICONERROR,
        MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_OKCANCEL, MB_SETFOREGROUND, MessageBoxW,
        SetForegroundWindow,
    },
};

use crate::{
    bootstrap::{self, Bootstrap},
    desktop_switch::{self, SwitchRequest, SwitchWaiter},
    frontend, process_identity,
    startup_owner::{self, OWNER_NAME, StartupOwner, WINDOW_MARKER},
    startup_state::StartupPhase,
    window_owner,
};

#[path = "desktop_quit_dialog.rs"]
mod quit_dialog;
pub use quit_dialog::{
    active_quit_message, confirm_active_quit, confirm_attachment_quit,
    confirm_connected_frontends_quit, confirm_local_draft_quit, confirm_pending_deletion_quit,
    confirm_stalled_shutdown_force, confirm_unchecked_local_drafts_quit, confirm_unresponsive_quit,
    confirm_unresponsive_settlement,
};

const OWNERSHIP_WAIT: Duration = Duration::from_secs(10);
const SHOW_WAIT: Duration = Duration::from_secs(2);
const SHOW_SHORTCUT_ID: u16 = 0x4747;

/// Runs the desktop shell or focuses the existing owner window.
///
/// # Errors
///
/// Returns an error if ownership, window configuration, or the application run fails.
pub fn run() -> Result<(), Box<dyn Error>> {
    let _owner = loop {
        match startup_owner::acquire(OWNER_NAME, WINDOW_MARKER, OWNERSHIP_WAIT)? {
            StartupOwner::Owner(owner) => break owner,
            StartupOwner::Existing(window) => {
                if !switch_existing(window)? {
                    return Ok(());
                }
            }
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
                report_failure(&format!("Cannot start Goldfinch: {error}"));
                app.handle().exit(1);
            } else {
                register_show_shortcut(app);
            }
            Ok(())
        })
        .run(context)?;
    Ok(())
}

/// Registers the desktop-wide show shortcut and warns about a registration failure.
pub fn register_show_shortcut(app: &tauri::App) {
    if let Err(error) = try_register_show_shortcut(app) {
        app.state::<Bootstrap>().feedback().report(
            "show-shortcut-registration",
            format!("Cannot register Alt+Shift+G: {error}"),
        );
    }
}

fn try_register_show_shortcut(app: &tauri::App) -> Result<(), Box<dyn Error>> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let hwnd = window.hwnd()?.0.expose_provenance().cast_signed();
    let handle = app.handle().clone();
    crate::global_shortcut::register(
        hwnd,
        SHOW_SHORTCUT_ID,
        MOD_ALT | MOD_SHIFT | MOD_NOREPEAT,
        u32::from(b'G'),
        move || {
            if let Err(error) = show_main(&handle) {
                report_failure(&format!("Cannot show Goldfinch: {error}"));
            }
        },
    )?;
    Ok(())
}

fn switch_existing(window: isize) -> io::Result<bool> {
    let pid = window_owner::process_id(window)?;
    let owner = desktop_switch::owner_process(pid)?;
    let requested = std::env::current_exe()?;
    let existing = process_identity::process_path_for_handle(&owner)?;
    if process_identity::same_path(&requested, &existing)? {
        window_owner::show_and_focus(window, SHOW_WAIT)?;
        return Ok(false);
    }

    let message: Vec<u16> = "Another Goldfinch executable is running. Quit it and start this one?"
        .encode_utf16()
        .chain([0])
        .collect();
    let title: Vec<u16> = "Goldfinch".encode_utf16().chain([0]).collect();
    // SAFETY: Both strings are NUL-terminated and the dialog has no owner.
    let answer = unsafe {
        MessageBoxW(
            ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OKCANCEL | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_SETFOREGROUND,
        )
    };
    match answer {
        IDCANCEL => {
            window_owner::show_and_focus(window, SHOW_WAIT)?;
            Ok(false)
        }
        IDOK => {
            if window_owner::process_id(window)? != pid {
                return Err(io::Error::other("The running Goldfinch window changed."));
            }
            let waiter = SwitchWaiter::new()?;
            window_owner::request_switch(window, waiter.request_id())?;
            switch_result(|| waiter.wait(&owner), show_switch_canceled)
        }
        _ => Err(io::Error::last_os_error()),
    }
}

fn switch_result(
    wait: impl FnOnce() -> io::Result<bool>,
    canceled: impl FnOnce() -> io::Result<()>,
) -> io::Result<bool> {
    let ready = wait()?;
    if !ready {
        canceled()?;
    }
    Ok(ready)
}

fn show_switch_canceled() -> io::Result<()> {
    let message: Vec<u16> = "The executable switch did not finish. The other Goldfinch may still be open. Start this executable again to retry."
        .encode_utf16()
        .chain([0])
        .collect();
    let title: Vec<u16> = "Goldfinch".encode_utf16().chain([0]).collect();
    // SAFETY: Both strings are NUL-terminated and the dialog has no owner.
    if unsafe {
        MessageBoxW(
            ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND,
        )
    } != IDOK
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Handles focus changes and hides the main window on close.
pub fn close_to_tray(window: &tauri::Window, event: &WindowEvent) {
    if window.label() == "main"
        && matches!(event, WindowEvent::Focused(true))
        && let Some(bootstrap) = window.try_state::<Bootstrap>()
        && let Err(error) = bootstrap.feedback().focus_gained(|| {
            let hwnd = window
                .hwnd()
                .map_err(|error| io::Error::other(error.to_string()))?;
            Ok(window_owner::is_foreground(hwnd.0.addr().cast_signed()))
        })
    {
        // A modal box would take focus and raise this event again when closed.
        bootstrap.feedback().report(
            "generation-sound-focus",
            format!("Cannot resume generation sound: {error}"),
        );
    }
    if window.label() == "main"
        && matches!(event, WindowEvent::Focused(false))
        && let Some(bootstrap) = window.try_state::<Bootstrap>()
        && let Err(error) = bootstrap.feedback().focus_lost()
    {
        bootstrap.feedback().report(
            "foreground-feedback-transfer",
            format!("Cannot transfer foreground feedback: {error}"),
        );
    }
    if window.label() == "main"
        && let WindowEvent::CloseRequested { api, .. } = event
    {
        api.prevent_close();
        if let Err(error) = window.hide() {
            report_failure(&format!("Cannot hide the window: {error}"));
        } else if let Some(bootstrap) = window.try_state::<Bootstrap>()
            && let Err(error) = bootstrap.feedback().focus_lost()
        {
            report_failure(&format!("Cannot transfer foreground feedback: {error}"));
        }
    }
}

/// Installs the tray icon and its show and quit actions.
///
/// # Errors
///
/// Returns an error if the menu, icon, or tray cannot be created.
pub fn create_tray(app: &tauri::App) -> Result<(), Box<dyn Error>> {
    let show = MenuItem::with_id(app, "show", "Show Goldfinch (&S)", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Goldfinch (&Q)", true, None::<&str>)?;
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
                    report_failure(&format!("Cannot show Goldfinch: {error}"));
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

/// Shows and focuses the main window or the dialog it owns.
///
/// # Errors
///
/// Returns an error if the window or dialog cannot be shown or focused.
pub fn show_main(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    window.show()?;
    window.unminimize()?;
    let owner = window.hwnd()?.0.cast();
    // SAFETY: The handle comes from the live main window.
    let popup = unsafe { GetLastActivePopup(owner) };
    // SAFETY: Win32 validates the opaque popup handle.
    if popup != owner && unsafe { IsWindowVisible(popup) } != 0 {
        // A modal dialog disables the main window, so focusing the window would strand the keyboard.
        // SAFETY: Win32 validates the opaque popup handle.
        if unsafe { SetForegroundWindow(popup) } == 0 {
            return Err(io::Error::other("Cannot focus the open dialog").into());
        }
        return Ok(());
    }
    window.set_focus()?;
    Ok(())
}

/// Navigates the main window to the embedded startup document if needed.
///
/// # Errors
///
/// Returns an error if the window, URL, or navigation is unavailable.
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

/// Allows embedded documents and the selected ready backend origin.
#[expect(
    clippy::print_stderr,
    reason = "Navigation can fail before application logging is initialized"
)]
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

/// Reveals the main window after shutdown fails.
pub fn show_shutdown_failure(app: &AppHandle) {
    if let Err(error) = show_main(app) {
        report_failure(&format!("Cannot show the shutdown failure: {error}"));
    }
}

/// Builds the owner window and registers its lifecycle callbacks.
///
/// # Errors
///
/// Returns an error if window creation or native ownership registration fails.
pub fn create_owner_window(
    app: &tauri::App,
    config: &WindowConfig,
    marker: &str,
) -> Result<(), Box<dyn Error>> {
    let handle = app.handle().clone();
    let link_handle = app.handle().clone();
    let window = WebviewWindowBuilder::from_config(app, config)?
        // Page links open in the default apps, never in another window of this app.
        .on_new_window(move |url, _features| {
            if let Err(error) = frontend::open_link(&url)
                && let Some(bootstrap) = link_handle.try_state::<Bootstrap>()
            {
                bootstrap.feedback().report("open-link", error);
            }
            NewWindowResponse::Deny
        })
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
    let hwnd = window.hwnd()?.0.addr().cast_signed();
    let show_handle = app.handle().clone();
    let quit_handle = app.handle().clone();
    let switch_handle = app.handle().clone();
    window_owner::mark_until_destroyed(
        hwnd,
        marker,
        move || {
            if let Err(error) = show_main(&show_handle) {
                report_failure(&format!("Cannot show Goldfinch: {error}"));
            }
        },
        move || request_quit(&quit_handle),
        move |pid, request| {
            let result = SwitchRequest::open(pid, request)
                .map_err(|error| error.to_string())
                .and_then(|request| {
                    bootstrap::quit_control::request_switch(
                        &switch_handle,
                        &switch_handle.state(),
                        request,
                    )
                });
            if let Err(error) = result {
                log::error!("Cannot switch desktop executable: {error}");
                return false;
            }
            true
        },
    )?;
    Ok(())
}

/// Displays a fatal desktop error, falling back to stderr if the dialog fails.
#[expect(
    clippy::print_stderr,
    reason = "The native error dialog can fail before logging is initialized"
)]
pub fn report_failure(detail: &str) {
    let message: Vec<u16> = format!("Goldfinch encountered an error.\n\n{detail}")
        .encode_utf16()
        .chain([0])
        .collect();
    let title: Vec<u16> = "Goldfinch".encode_utf16().chain([0]).collect();
    // SAFETY: Both strings are NUL-terminated and the null owner requests an unowned dialog.
    if unsafe {
        MessageBoxW(
            ptr::null_mut(),
            message.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR | MB_SETFOREGROUND,
        )
    } == 0
    {
        eprintln!("Goldfinch encountered an error: {detail}");
    }
}

#[cfg(test)]
mod switch_result_tests {
    use std::cell::Cell;

    use super::*;

    #[test]
    fn canceled_switch_notifies_without_starting_the_new_executable() {
        let waiter = SwitchWaiter::new().unwrap();
        let request = SwitchRequest::open(std::process::id(), waiter.request_id()).unwrap();
        let owner = desktop_switch::owner_process(std::process::id()).unwrap();
        drop(request);
        let notified = Cell::new(false);
        let result = switch_result(
            || waiter.wait(&owner),
            || {
                notified.set(true);
                Ok(())
            },
        )
        .unwrap();
        assert!(!result);
        assert!(notified.get());
    }

    #[test]
    fn successful_switch_does_not_report_cancellation() {
        assert!(
            switch_result(
                || Ok(true),
                || Err(io::Error::other("unexpected cancellation"))
            )
            .unwrap()
        );
    }

    #[test]
    fn cancellation_notice_failure_is_reported() {
        assert!(switch_result(|| Ok(false), || Err(io::Error::other("notice failed"))).is_err());
    }
}
