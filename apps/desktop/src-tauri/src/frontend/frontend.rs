use tauri::{
    AppHandle, Manager, State,
    ipc::{CapabilityBuilder, CommandScope},
    plugin::{Builder, TauriPlugin},
};
use tauri_plugin_dialog::DialogExt;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_6;
use windows_core::Interface;
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

use crate::{
    bootstrap::{Bootstrap, open_path},
    desktop_startup,
    recycle::{self, RecycleOutcome, RecycleReport},
    startup_state::{StartupPhase, StartupSnapshot},
};

#[path = "connection_frontend.rs"]
mod connection_frontend;
#[path = "feedback_frontend.rs"]
mod feedback_frontend;
#[path = "feedback_frontend_sequence.rs"]
mod feedback_frontend_sequence;
#[path = "frontend_diagnostics.rs"]
mod frontend_diagnostics;
#[path = "frontend_updates.rs"]
mod frontend_updates;
#[path = "provider_browser.rs"]
mod provider_browser;
#[path = "proxy_sign_in.rs"]
mod proxy_sign_in;
#[path = "session_file_frontend.rs"]
mod session_file_frontend;

pub fn plugin() -> TauriPlugin<tauri::Wry> {
    Builder::new("desktop")
        .invoke_handler(tauri::generate_handler![
            action,
            connection_frontend::prepare_local_backend,
            connection_frontend::select_connection,
            frontend_updates::check_updates,
            frontend_updates::download_update,
            frontend_updates::install_update,
            open_browser_task_manager,
            provider_browser::open_provider_url,
            proxy_sign_in::open_proxy_sign_in,
            session_file_frontend::choose_folder,
            session_file_frontend::choose_session_file,
            choose_attachments,
            clipboard_files,
            quit_draft_reply,
            begin_deletion_decision,
            end_deletion_decision,
            recycle_session,
            feedback_frontend::feedback_connect,
            feedback_frontend::feedback_connection_active,
            feedback_frontend::feedback_disconnect,
            feedback_frontend::feedback_claim,
            feedback_frontend::feedback_acknowledge,
            feedback_frontend::feedback_remember_ordered,
            feedback_frontend::feedback_latest,
            feedback_frontend::feedback_repeat_reply,
            feedback_frontend_sequence::feedback_share_sequence,
            feedback_frontend::feedback_provider_presented,
            feedback_frontend::feedback_typing
        ])
        .build()
}

pub(crate) fn reset_feedback_sequence() {
    feedback_frontend_sequence::reset();
}

pub fn allow_origin(app: &AppHandle, origin: &str) -> tauri::Result<()> {
    app.add_capability(capability(origin))
}

fn capability(origin: &str) -> CapabilityBuilder {
    let capability = CapabilityBuilder::new(format!("desktop-{origin}")).window("main");
    let capability = if origin == "http://tauri.localhost" {
        capability.local(true)
    } else {
        capability.remote(format!("{origin}/*")).local(false)
    };
    capability
        .permission_scoped(
            "desktop:allow-action",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-prepare-local-backend",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-select-connection",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-check-updates",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-download-update",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-install-update",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-open-browser-task-manager",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-open-provider-url",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-open-proxy-sign-in",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-choose-folder",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-choose-session-file",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-choose-attachments",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-clipboard-files",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-quit-draft-reply",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-begin-deletion-decision",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-end-deletion-decision",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-recycle-session",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-connect",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-connection-active",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-disconnect",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-claim",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-acknowledge",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-remember-ordered",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-share-sequence",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-latest",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-repeat-reply",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-provider-presented",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
        .permission_scoped(
            "desktop:allow-feedback-typing",
            vec![origin.to_owned()],
            Vec::<String>::new(),
        )
}

