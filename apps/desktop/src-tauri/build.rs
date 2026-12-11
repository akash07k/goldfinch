//! Configures the Tauri desktop plugin and Windows linker settings.

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().plugin(
        "desktop",
        tauri_build::InlinedPlugin::new().commands(&[
            "action",
            "prepare_local_backend",
            "select_connection",
            "check_updates",
            "download_update",
            "install_update",
            "open_browser_task_manager",
            "open_provider_url",
            "open_proxy_sign_in",
            "choose_folder",
            "choose_session_file",
            "choose_attachments",
            "clipboard_files",
            "quit_draft_reply",
            "begin_deletion_decision",
            "end_deletion_decision",
            "recycle_session",
            "feedback_connect",
            "feedback_connection_active",
            "feedback_disconnect",
            "feedback_claim",
            "feedback_acknowledge",
            "feedback_remember_ordered",
            "feedback_share_sequence",
            "feedback_latest",
            "feedback_repeat_reply",
            "feedback_provider_presented",
            "feedback_typing",
        ]),
    ))
    .expect("failed to build Tauri application");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        // Test binaries need Common Controls v6 when Tauri links TaskDialogIndirect.
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
}
