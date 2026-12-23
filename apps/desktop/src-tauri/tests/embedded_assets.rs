//! Tests for frontend assets embedded in the desktop application.
#![cfg(windows)]

#[test]
fn tauri_context_contains_the_expected_frontend_assets() {
    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    let paths: Vec<_> = context
        .assets()
        .iter()
        .map(|(path, _)| path.into_owned())
        .collect();
    assert!(
        paths.iter().any(|path| path == "/bootstrap.html"),
        "assets={paths:?}; build={:?}",
        context.config().build
    );
}
