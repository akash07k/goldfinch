use std::{
    io,
    sync::{Arc, atomic::Ordering},
    thread,
};

use tauri::{AppHandle, Manager, State};

use super::Bootstrap;
use crate::{
    deletion_gate::QuitGuard, desktop_runtime::DesktopRuntime, draft_quit::DraftQuit,
    startup_state::StartupPhase, updates::PreparedUpdate,
};

pub(super) fn request_quit_with_update(
    app: &AppHandle,
    bootstrap: &State<'_, Bootstrap>,
    update: Option<PreparedUpdate>,
) -> Result<(), String> {
    let remote = bootstrap.remote_endpoint()?.is_some();
    if remote && update.is_some() {
        return Err("Installing updates is unavailable while using a remote backend.".into());
    }
    let Some(quit) = bootstrap
        .deletion_gate
        .begin_quit()
        .map_err(|error| error.to_string())?
    else {
        return if update.is_some() {
            Err("Quit is already in progress. Try installing the update again.".into())
        } else {
            Ok(())
        };
    };
    if bootstrap
        .deletion_active()
        .map_err(|error| error.to_string())?
    {
        crate::desktop_startup::show_main(app).map_err(|error| error.to_string())?;
    }
    let runtime = Arc::clone(&bootstrap.runtime);
    let draft_quit = Arc::clone(&bootstrap.draft_quit);
    let initialized = bootstrap.initialized.load(Ordering::SeqCst);
    let frontend_opened = bootstrap.frontend_opened.load(Ordering::SeqCst);
    let worker_app = app.clone();
    thread::Builder::new()
        .name("goldfinch-quit".into())
        .spawn(move || {
            let result = if remote {
                let result = quit.wait_for_deletion().and_then(|()| {
                    let local_started = worker_app
                        .state::<Bootstrap>()
                        .local_started
                        .load(Ordering::SeqCst);
                    crate::quit::quit_remote_selected(
                        &worker_app,
                        &runtime,
                        &draft_quit,
                        local_started.into(),
                    )
                });
                drop(quit);
                result
            } else {
                quit_after_deletion(
                    &worker_app,
                    &runtime,
                    &draft_quit,
                    QuitSnapshot {
                        initialized,
                        frontend_opened,
                    },
                    quit,
                    update,
                )
            };
            if let Err(error) = result {
                crate::desktop_startup::show_shutdown_failure(&worker_app);
                crate::desktop_startup::report_failure(&error.to_string());
            }
        })
        .map_err(|error| format!("Cannot start the Quit check: {error}"))?;
    Ok(())
}

#[derive(Clone, Copy)]
struct QuitSnapshot {
    initialized: bool,
    frontend_opened: bool,
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "The quit guard must be retained until the workflow finishes"
)]
fn quit_after_deletion(
    app: &AppHandle,
    runtime: &DesktopRuntime,
    draft_quit: &DraftQuit,
    snapshot: QuitSnapshot,
    quit: QuitGuard,
    update: Option<PreparedUpdate>,
) -> io::Result<()> {
    quit.wait_for_deletion()?;
    let QuitSnapshot {
        initialized,
        frontend_opened,
    } = snapshot;
    let snapshot = runtime.snapshot()?;
    if update.is_some() && (!initialized || snapshot.phase != StartupPhase::Ready) {
        return Err(io::Error::other(
            "The backend is not ready to install an update. Restart it and try again.",
        ));
    }
    if !initialized
        || snapshot.phase == StartupPhase::Stopped
        || (snapshot.phase == StartupPhase::Error && snapshot.retry_allowed)
    {
        if frontend_opened && !crate::desktop_startup::confirm_unchecked_local_drafts_quit(app)? {
            return Ok(());
        }
        app.exit(0);
        return Ok(());
    }
    if snapshot.phase == StartupPhase::Error {
        if crate::desktop_startup::confirm_stalled_shutdown_force(app)?
            && (!frontend_opened
                || crate::desktop_startup::confirm_unchecked_local_drafts_quit(app)?)
        {
            runtime.force_failed_shutdown()?;
        }
        return Ok(());
    }
    if snapshot.phase == StartupPhase::Stopping {
        return Ok(());
    }
    if snapshot.phase == StartupPhase::Ready {
        let endpoint = snapshot
            .endpoint
            .ok_or_else(|| io::Error::other("The Local backend endpoint is unavailable."))?;
        return crate::quit::quit_ready(app, runtime, draft_quit, update, Some(&endpoint));
    }
    if frontend_opened && !crate::desktop_startup::confirm_unchecked_local_drafts_quit(app)? {
        return Ok(());
    }
    runtime.request_shutdown()?;
    crate::desktop_startup::show_bootstrap(app).map_err(|error| io::Error::other(error.to_string()))
}
