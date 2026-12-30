use std::io;

use crate::{
    bootstrap::Bootstrap,
    feedback_coordinator::{Announcement, AnnouncementDetails, FeedbackOffer},
    window_owner,
};
use tauri::{State, ipc::Channel, ipc::CommandScope};

fn authorize(
    bootstrap: &Bootstrap,
    window: &tauri::WebviewWindow,
    scope: &CommandScope<String>,
) -> Result<(), String> {
    super::authorize_frontend(&bootstrap.snapshot()?, window, scope.allows())
}

fn id(value: &str) -> Result<u64, String> {
    value
        .parse()
        .map_err(|_| "Invalid feedback identifier.".into())
}

fn foreground(window: &tauri::WebviewWindow) -> io::Result<bool> {
    let hwnd = window
        .hwnd()
        .map_err(|error| io::Error::other(error.to_string()))?;
    Ok(window.label() == "main" && window_owner::is_foreground(hwnd.0.addr().cast_signed()))
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_remember_ordered(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    document: &str,
    sequence: &str,
    message: String,
    details: Option<AnnouncementDetails>,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .remember_ordered(id(document)?, id(sequence)?, message, details)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_latest(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<Option<Announcement>, String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .latest()
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_repeat_reply(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    request: &str,
    document: Option<&str>,
    sequence: Option<&str>,
) -> Result<bool, String> {
    authorize(&bootstrap, &window, &scope)?;
    let identity = match (document, sequence) {
        (Some(document), Some(sequence)) => Some((id(document)?, id(sequence)?)),
        (None, None) => None,
        _ => return Err("Invalid repeat response.".into()),
    };
    bootstrap
        .repeat_sync()
        .respond(id(request)?, || {
            if let Some((document, sequence)) = identity {
                bootstrap
                    .feedback()
                    .repeat_latest_if_current(document, sequence)
            } else {
                bootstrap.feedback().repeat_unavailable()?;
                Ok(true)
            }
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_provider_presented(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    operation: &str,
) -> Result<bool, String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .provider_presented(operation)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_connect(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    channel: Channel<FeedbackOffer>,
) -> Result<String, String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .connect(channel)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_connection_active(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
) -> Result<bool, String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .connection_active(id(connection)?)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_disconnect(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .disconnect(id(connection)?)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_claim(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
    delivery: &str,
) -> Result<bool, String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .claim(id(connection)?, id(delivery)?, || foreground(&window))
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_suppress_progress(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
    delivery: &str,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .suppress_progress(id(connection)?, id(delivery)?)
        .map_err(|error| error.to_string())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn feedback_typing(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
    sequence: &str,
    theme: Option<&str>,
    pause_ms: Option<u32>,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .typing(id(connection)?, id(sequence)?, theme, pause_ms, || {
            foreground(&window)
        })
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
#[expect(
    clippy::fn_params_excessive_bools,
    reason = "The frontend IPC carries the sound mute as one boolean."
)]
pub(super) fn feedback_sound_muted(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
    muted: bool,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .set_sound_muted(id(connection)?, muted, || foreground(&window))
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
#[expect(
    clippy::fn_params_excessive_bools,
    reason = "The frontend IPC carries the progress-speech mute as one boolean."
)]
pub(super) fn feedback_progress_speech_muted(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
    muted: bool,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .set_progress_speech_muted(id(connection)?, muted)
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
#[expect(
    clippy::fn_params_excessive_bools,
    reason = "The command preserves the frontend's delivered and shortened IPC fields."
)]
pub(super) fn feedback_acknowledge(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    connection: &str,
    delivery: &str,
    delivered: bool,
    shortened: bool,
) -> Result<(), String> {
    authorize(&bootstrap, &window, &scope)?;
    bootstrap
        .feedback()
        .acknowledge(id(connection)?, id(delivery)?, delivered, shortened)
        .map_err(|error| error.to_string())
}
