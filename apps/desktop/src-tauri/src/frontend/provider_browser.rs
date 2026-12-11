use tauri::{State, ipc::CommandScope};

use super::authorize_frontend;
use crate::bootstrap::{Bootstrap, open_path};

fn browser_url(value: &str) -> Result<(), String> {
    let url = tauri::Url::parse(value).map_err(|_| "Invalid provider URL.".to_owned())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Invalid provider URL.".into());
    }
    Ok(())
}

#[tauri::command]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri injects owned state, window, and scope command arguments."
)]
pub(super) fn open_provider_url(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    url: String,
) -> Result<(), String> {
    authorize_frontend(&bootstrap.snapshot()?, &window, scope.allows())?;
    browser_url(&url)?;
    open_path(Some(url), "provider URL").map_err(|_| "Cannot open the provider URL.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_web_urls_without_exposing_invalid_values() {
        assert!(browser_url("https://example.test/authorize?code=secret").is_ok());
        assert!(browser_url("http://127.0.0.1:1234/login").is_ok());
        for value in [
            "file:///C:/secret",
            "javascript:alert(1)",
            "https://user:secret@example.test",
            "not a URL secret",
        ] {
            assert_eq!(browser_url(value).unwrap_err(), "Invalid provider URL.");
        }
    }
}
