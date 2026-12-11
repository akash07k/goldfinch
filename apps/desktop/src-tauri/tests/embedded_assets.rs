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
    if std::env::var_os("GOLDFINCH_TEST_EMBEDDED_FRONTEND").is_some() {
        assert!(paths.iter().any(|path| path == "/index.html"));
        assert!(paths.iter().any(|path| {
            path.starts_with("/assets/")
                && std::path::Path::new(path)
                    .extension()
                    .is_some_and(|ext| ext == "js")
        }));
        assert!(paths.iter().any(|path| {
            path.starts_with("/assets/")
                && std::path::Path::new(path)
                    .extension()
                    .is_some_and(|ext| ext == "css")
        }));
    }
}
