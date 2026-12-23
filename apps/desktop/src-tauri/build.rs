//! Provides the Prism speech library and configures the Tauri desktop plugin.

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

/// Builds Prism only when its DLL is absent, then puts a copy beside the executables.
fn provide_prism() {
    let library =
        PathBuf::from(env::var_os("PRISM_LIB_DIR").expect(".cargo/config.toml sets PRISM_LIB_DIR"));
    let dll = library.join("prism.dll");
    println!("cargo:rerun-if-env-changed=PRISM_LIB_DIR");
    println!("cargo:rerun-if-changed={}", dll.display());
    if !dll.is_file() {
        let status = Command::new("bun")
            .args(["--no-install", "../../../tools/prism/build.ts"])
            .status()
            .expect("Bun is required to build Prism");
        assert!(status.success(), "building Prism failed");
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));
    let profile = out
        .ancestors()
        .find(|path| path.file_name().is_some_and(|name| name == "build"))
        .and_then(Path::parent)
        .expect("OUT_DIR is inside the profile's build directory");
    fs::copy(&dll, profile.join("prism.dll")).expect("failed to copy prism.dll");
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "windows") {
        provide_prism();
    }
    tauri_build::try_build(tauri_build::Attributes::new().plugin(
        "desktop",
        tauri_build::InlinedPlugin::new().commands(&[
            "action",
            "prepare_local_backend",
            "select_connection",
            "desktop_version",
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
}
