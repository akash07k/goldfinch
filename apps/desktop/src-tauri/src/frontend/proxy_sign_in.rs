use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, ipc::CommandScope};

use crate::bootstrap::Bootstrap;

use super::{authorize_frontend, reauthorize_frontend};

pub(super) const LABEL: &str = "proxy-sign-in";

#[tauri::command]
pub(super) async fn open_proxy_sign_in(
    app: AppHandle,
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
) -> Result<(), String> {
    let snapshot = bootstrap.snapshot()?;
    authorize_frontend(&snapshot, &window, scope.allows())?;
    let endpoint = bootstrap
        .remote_endpoint()?
        .ok_or("Select a remote backend before signing in.")?;
    let url = endpoint
        .parse::<tauri::Url>()
        .map_err(|_| "The backend address is invalid.")?;
    if let Some(existing) = app.get_webview_window(LABEL) {
        return existing
            .unminimize()
            .and_then(|()| existing.set_focus())
            .map_err(|error| error.to_string());
    }
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "main")
        .cloned()
        .ok_or("The main window configuration is unavailable.")?;
    config.label = LABEL.into();
    config.title = "Sign in to backend".into();
    config.url = WebviewUrl::External(url);
    config.visible = true;
    config.focus = true;
    let sign_in = WebviewWindowBuilder::from_config(&app, &config)
        .map_err(|error| error.to_string())?
        .on_navigation(|url| {
            matches!(url.scheme(), "http" | "https") || url.as_str() == "about:blank"
        })
        .build()
        .map_err(|error| format!("Cannot open the sign-in window: {error}"))?;
    let active = bootstrap
        .snapshot()
        .and_then(|current| reauthorize_frontend(&current, &window, scope.allows(), &snapshot));
    if let Err(error) = active {
        sign_in
            .close()
            .map_err(|close| format!("{error}; cannot close sign-in: {close}"))?;
        return Err(error);
    }
    Ok(())
}
