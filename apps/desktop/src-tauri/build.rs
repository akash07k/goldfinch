//! Provides the Prism speech library and configures the Tauri desktop plugin.

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

#[path = "src/frontend/command_names.rs"]
mod command_names;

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
    // Cargo puts this folder on PATH for test executables, which load the DLL as they start.
    println!("cargo:rustc-link-search=native={}", speech.display());
    // The application loads the DLL from `speech` itself, before its first Prism call.
    // A manifest dependency would be copied into Velopack's launcher, which has no such folder.
    println!("cargo:rustc-link-arg-bins=/DELAYLOAD:prism.dll");
    println!("cargo:rustc-link-arg-bins=delayimp.lib");
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "windows") {
        provide_prism();
    }
    tauri_build::try_build(tauri_build::Attributes::new().plugin(
        "desktop",
        tauri_build::InlinedPlugin::new().commands(command_names::COMMANDS),
    ))
    .expect("failed to build Tauri application");
}
