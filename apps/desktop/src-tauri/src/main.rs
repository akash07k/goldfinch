//! Starts the desktop application and initializes Velopack on Windows.

#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    velopack::VelopackApp::build()
        .set_auto_apply_on_startup(false)
        .run();

    app_lib::run();
}
