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

fn link_target(url: &tauri::Url) -> Result<String, String> {
    if url.scheme() == "mailto" {
        // Mail handlers receive the URL on a command line, where a quote ends the argument.
        return Ok(url.as_str().replace('"', "%22"));
    }
    browser_url(url.as_str()).map_err(|_| "Only web and email links can be opened.".to_owned())?;
    Ok(url.as_str().to_owned())
}

/// Opens a web or email link in the default application.
pub(crate) fn open_link(url: &tauri::Url) -> Result<(), String> {
    open_path(Some(link_target(url)?), "link").map_err(|_| "Cannot open the link.".into())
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

    #[test]
    fn page_links_allow_web_and_email_targets() {
        let target = |value: &str| link_target(&tauri::Url::parse(value).unwrap());
        assert_eq!(
            target("https://example.test/docs#part").unwrap(),
            "https://example.test/docs#part"
        );
        assert_eq!(
            target("mailto:team@example.test").unwrap(),
            "mailto:team@example.test"
        );
        assert_eq!(target("mailto:a\" --x").unwrap(), "mailto:a%22 --x");
        for value in [
            "file:///C:/secret",
            "ms-settings:display",
            "https://user:secret@example.test",
        ] {
            assert!(target(value).is_err(), "{value}");
        }
    }
}
