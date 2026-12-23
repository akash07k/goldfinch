//! Provides the Prism speech library and configures the Tauri desktop plugin.

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

/// Builds Prism only when its DLL is absent, then puts a copy in the executables' `speech` folder.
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
    let speech = profile.join("speech");
    fs::create_dir_all(&speech).expect("failed to create the speech folder");
    fs::copy(&dll, speech.join("prism.dll")).expect("failed to copy prism.dll");
    fs::write(
        speech.join("speech.manifest"),
        include_str!("speech.manifest"),
    )
    .expect("failed to write speech.manifest");
    // Cargo puts this folder on PATH for test executables, which have no `speech` dependency.
    println!("cargo:rustc-link-search=native={}", speech.display());
}

/// Writes the Windows manifest with the linker, so that only the application looks in `speech`.
/// Tauri would link one manifest into the test executables too, which have no such folder.
fn link_manifest() {
    for argument in [
        "/MANIFEST:EMBED",
        "/MANIFESTUAC:NO",
        "/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'",
    ] {
        println!("cargo:rustc-link-arg={argument}");
    }
    println!(
        "cargo:rustc-link-arg-bins=/MANIFESTDEPENDENCY:type='win32' name='speech' version='1.0.0.0'"
    );
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "windows") {
        provide_prism();
        link_manifest();
    }
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    let attributes = tauri_build::Attributes::new().windows_attributes(windows);
    tauri_build::try_build(attributes.plugin(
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
