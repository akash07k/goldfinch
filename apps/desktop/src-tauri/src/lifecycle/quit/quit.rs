use std::{io, time::Duration};

use tauri::{AppHandle, Manager};

use crate::{
    desktop_runtime::{AfterShutdown, DesktopRuntime},
    draft_quit::{DraftCheck, DraftQuit, DraftQuitRequest},
    startup_state::StartupPhase,
};

const DRAFT_QUIT_TIMEOUT: Duration = Duration::from_secs(10);

enum QuitOutcome {
    Canceled,
    Graceful,
    Forced,
}

#[derive(Clone, Copy)]
pub(crate) enum LocalBackend {
    Started,
    NotStarted,
}

impl From<bool> for LocalBackend {
    fn from(started: bool) -> Self {
        if started {
            Self::Started
        } else {
            Self::NotStarted
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum LocalDraftRisk {
    None,
    Unchecked,
    AtRisk(u32),
}

fn local_draft_risk(count: Option<u32>) -> LocalDraftRisk {
    match count {
        None => LocalDraftRisk::Unchecked,
        Some(0) => LocalDraftRisk::None,
        Some(count) => LocalDraftRisk::AtRisk(count),
    }
}

fn draft_event(
    app: &AppHandle,
    name: &str,
    id: &str,
    local_endpoint: Option<&str>,
) -> io::Result<()> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| io::Error::other("The main window is unavailable"))?;
    let detail = match local_endpoint {
        Some(endpoint) => serde_json::json!({ "id": id, "localEndpoint": endpoint }),
        None => serde_json::json!(id),
    };
    window
        .eval(format!(
            "window.dispatchEvent(new CustomEvent('goldfinch:{name}-quit', {{detail:{detail}}}));"
        ))
        .map_err(|error| io::Error::other(format!("Cannot contact the editor: {error}")))
}

pub(crate) fn quit_ready(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    drafts: &DraftQuit,
    action: Option<AfterShutdown>,
    local_endpoint: Option<&str>,
) -> io::Result<()> {
    let switching = matches!(action, Some(AfterShutdown::Switch(_)));
    let (request, check) = prepare_drafts(app, drafts)?;
    let result = (|| {
        if !confirm_local_drafts(app, check.as_ref())? {
            return Ok(QuitOutcome::Canceled);
        }
        check_and_confirm_quit(app, runtime)
    })()
    .and_then(|outcome| {
        if matches!(outcome, QuitOutcome::Graceful) {
            let settle = if check.is_some() {
                settle_drafts(app, drafts, local_endpoint)
            } else {
                Ok(())
            };
            settle_and_request_quit(app, runtime, settle, action)
        } else {
            Ok(outcome)
        }
    });
    release_canceled_drafts(app, &request.id, &result)?;
    let outcome = result?;
    if !matches!(outcome, QuitOutcome::Canceled) {
        if !switching || matches!(outcome, QuitOutcome::Forced) {
            crate::desktop_startup::show_bootstrap(app)
                .map_err(|error| io::Error::other(error.to_string()))?;
        }
        if matches!(outcome, QuitOutcome::Forced) && runtime.wait_for_shutdown_timeout()? {
            crate::desktop_startup::show_shutdown_failure(app);
        }
    }
    Ok(())
}

/// Asks the editor to report its drafts. The check is `None` when the editor does not answer.
fn prepare_drafts(
    app: &AppHandle,
    drafts: &DraftQuit,
) -> io::Result<(DraftQuitRequest, Option<DraftCheck>)> {
    let request = drafts.begin()?;
    let prepare = draft_event(app, "prepare", &request.id, None)
        .and_then(|()| drafts.wait(&request, DRAFT_QUIT_TIMEOUT));
    let check = match prepare {
        Ok(check) => Some(check),
        Err(error) if error.kind() == io::ErrorKind::TimedOut => None,
        Err(error) => {
            drafts.cancel(&request.id)?;
            let error = io::Error::new(error.kind(), format!("Goldfinch did not quit. {error}"));
            return match draft_event(app, "release", &request.id, None) {
                Ok(()) => Err(error),
                Err(release) => Err(io::Error::other(format!("{error}; {release}"))),
            };
        }
    };
    Ok((request, check))
}

fn confirm_local_drafts(app: &AppHandle, check: Option<&DraftCheck>) -> io::Result<bool> {
    let Some(check) = check else {
        return crate::desktop_startup::confirm_unchecked_local_drafts_quit(app);
    };
    if !check.attachments.is_empty()
        && !crate::desktop_startup::confirm_attachment_quit(app, &check.attachments)?
    {
        return Ok(false);
    }
    match local_draft_risk(check.local_drafts) {
        LocalDraftRisk::None => Ok(true),
        LocalDraftRisk::Unchecked => {
            crate::desktop_startup::confirm_unchecked_local_drafts_quit(app)
        }
        LocalDraftRisk::AtRisk(count) => {
            crate::desktop_startup::confirm_local_draft_quit(app, count)
        }
    }
}

pub(crate) fn quit_remote_selected(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    drafts: &DraftQuit,
    local_backend: LocalBackend,
    action: Option<AfterShutdown>,
) -> io::Result<()> {
    if matches!(local_backend, LocalBackend::NotStarted) {
        return quit_remote(app, drafts, action);
    }
    let state = runtime.snapshot()?;
    match state.phase {
        StartupPhase::Ready => {
            let endpoint = state
                .endpoint
                .ok_or_else(|| io::Error::other("The Local backend endpoint is unavailable."))?;
            quit_ready(app, runtime, drafts, action, Some(&endpoint))
        }
        StartupPhase::Stopped => quit_remote(app, drafts, action),
        StartupPhase::Error if state.retry_allowed => quit_remote(app, drafts, action),
        StartupPhase::Error => quit_remote_failed_local(app, runtime, drafts),
        StartupPhase::Starting => Err(io::Error::other(
            "The Local backend is still starting. Wait for it to finish before quitting.",
        )),
        StartupPhase::Stopping => Ok(()),
        StartupPhase::ShutdownError => {
            runtime.request_shutdown()?;
            crate::desktop_startup::show_bootstrap(app)
                .map_err(|error| io::Error::other(error.to_string()))
        }
    }
}

fn quit_remote(
    app: &AppHandle,
    drafts: &DraftQuit,
    action: Option<AfterShutdown>,
) -> io::Result<()> {
    let (request, check) = prepare_drafts(app, drafts)?;
    let result = (|| {
        if !confirm_local_drafts(app, check.as_ref())? {
            return Ok(QuitOutcome::Canceled);
        }
        if check.is_some() {
            settle_drafts(app, drafts, None)?;
        }
        Ok(QuitOutcome::Graceful)
    })();
    release_canceled_drafts(app, &request.id, &result)?;
    if matches!(result?, QuitOutcome::Graceful) {
        if let Some(action) = action {
            action.finish_without_backend()?;
        }
        app.exit(0);
    }
    Ok(())
}

fn quit_remote_failed_local(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    drafts: &DraftQuit,
) -> io::Result<()> {
    let (request, check) = prepare_drafts(app, drafts)?;
    let result = (|| {
        if !confirm_local_drafts(app, check.as_ref())? {
            return Ok(QuitOutcome::Canceled);
        }
        if !crate::desktop_startup::confirm_stalled_shutdown_force(app)? {
            return Ok(QuitOutcome::Canceled);
        }
        if check.is_some() {
            settle_drafts(app, drafts, None)?;
        }
        runtime.force_failed_shutdown()?;
        Ok(QuitOutcome::Forced)
    })();
    release_canceled_drafts(app, &request.id, &result)?;
    if matches!(result?, QuitOutcome::Forced) {
        crate::desktop_startup::show_bootstrap(app)
            .map_err(|error| io::Error::other(error.to_string()))?;
        if runtime.wait_for_shutdown_timeout()? {
            crate::desktop_startup::show_shutdown_failure(app);
        }
    }
    Ok(())
}

fn release_canceled_drafts(
    app: &AppHandle,
    request_id: &str,
    result: &io::Result<QuitOutcome>,
) -> io::Result<()> {
    if matches!(result, Ok(QuitOutcome::Canceled) | Err(_))
        && let Err(release) = draft_event(app, "release", request_id, None)
    {
        return Err(io::Error::other(match result {
            Err(error) => format!("{error}; {release}"),
            _ => release.to_string(),
        }));
    }
    Ok(())
}

fn check_and_confirm_quit(app: &AppHandle, runtime: &DesktopRuntime) -> io::Result<QuitOutcome> {
    let state = match runtime.check_quit() {
        Ok(state) => state,
        Err(error) if error.kind() == io::ErrorKind::TimedOut => {
            let force = match crate::desktop_startup::confirm_unresponsive_quit(app) {
                Ok(force) => force,
                Err(dialog_error) => {
                    if let Err(cancel_error) = runtime.cancel_quit() {
                        return Err(io::Error::other(format!(
                            "{dialog_error}; cannot confirm conversation admission was restored: {cancel_error}"
                        )));
                    }
                    return Err(dialog_error);
                }
            };
            if force {
                runtime.request_force_quit()?;
                return Ok(QuitOutcome::Forced);
            }
            runtime.cancel_quit().map_err(|error| {
                io::Error::other(format!(
                    "Quit canceled, but conversation admission could not be confirmed as restored: {error}"
                ))
            })?;
            return Ok(QuitOutcome::Canceled);
        }
        Err(error) => return Err(error),
    };
    if let crate::control_message::QuitDraftState::Error { message } = state.drafts {
        let detail = format!("Cannot check drafts or session history. Quit canceled.\n\n{message}");
        return match runtime.cancel_quit() {
            Ok(()) => Err(io::Error::other(detail)),
            Err(error) => Err(io::Error::other(format!(
                "{detail}; cannot restore conversation admission: {error}"
            ))),
        };
    }
    let confirm = || -> io::Result<bool> {
        if state.connected_frontends > 0
            && !crate::desktop_startup::confirm_connected_frontends_quit(
                app,
                state.connected_frontends,
            )?
        {
            return Ok(false);
        }
        if state.pending_deletion_shutdown
            && !crate::desktop_startup::confirm_pending_deletion_quit(app)?
        {
            return Ok(false);
        }
        if (!state.sessions.is_empty() || state.omitted.is_some())
            && !crate::desktop_startup::confirm_active_quit(
                app,
                &state.sessions,
                state.omitted.as_ref(),
            )?
        {
            return Ok(false);
        }
        Ok(true)
    };
    match confirm() {
        Ok(true) => {}
        Ok(false) => {
            runtime.cancel_quit()?;
            return Ok(QuitOutcome::Canceled);
        }
        Err(error) => {
            if let Err(cancel_error) = runtime.cancel_quit() {
                return Err(io::Error::other(format!(
                    "{error}; cannot restore conversation admission: {cancel_error}"
                )));
            }
            return Err(error);
        }
    }
    Ok(QuitOutcome::Graceful)
}

fn settle_and_request_quit(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    settle: io::Result<()>,
    action: Option<AfterShutdown>,
) -> io::Result<QuitOutcome> {
    let result = match settle {
        Ok(()) => match action {
            Some(AfterShutdown::Update(update)) => runtime.request_update_shutdown(*update),
            Some(AfterShutdown::Switch(request)) => runtime.request_switch_shutdown(app, request),
            None => runtime.request_shutdown(),
        }
        .map(|()| QuitOutcome::Graceful),
        Err(error) if error.kind() == io::ErrorKind::TimedOut => {
            match crate::desktop_startup::confirm_unresponsive_settlement(app) {
                Ok(true) => runtime.request_force_quit().map(|()| QuitOutcome::Forced),
                Ok(false) => return runtime.cancel_quit().map(|()| QuitOutcome::Canceled),
                Err(error) => Err(error),
            }
        }
        Err(error) => Err(io::Error::other(format!("Cannot finish quitting: {error}"))),
    };
    if let Err(error) = result {
        if let Err(cancel_error) = runtime.cancel_quit() {
            return Err(io::Error::other(format!(
                "{error}; cannot restore conversation admission: {cancel_error}"
            )));
        }
        return Err(error);
    }
    result
}

fn settle_drafts(
    app: &AppHandle,
    drafts: &DraftQuit,
    local_endpoint: Option<&str>,
) -> io::Result<()> {
    let request = drafts.begin()?;
    let result = draft_event(app, "settle", &request.id, local_endpoint)
        .and_then(|()| drafts.wait(&request, DRAFT_QUIT_TIMEOUT));
    drafts.cancel(&request.id)?;
    result.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_draft_report_is_not_treated_as_no_drafts() {
        assert_eq!(local_draft_risk(None), LocalDraftRisk::Unchecked);
        assert_eq!(local_draft_risk(Some(0)), LocalDraftRisk::None);
        assert_eq!(local_draft_risk(Some(2)), LocalDraftRisk::AtRisk(2));
    }
}
