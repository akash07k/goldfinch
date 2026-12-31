use std::{
    io,
    path::{Path, PathBuf},
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
};

use tauri::AppHandle;

use super::{DesktopRuntime, StartupPaths, text};
use crate::{
    log_runs::create_log_run,
    native_logging::{DebugLogging, native_log_builder},
    payload::{self, Payload},
};

const RUNTIME_TIMEOUT: Duration = Duration::from_secs(5);

impl DesktopRuntime {
    pub(super) fn register_native_logging(
        &self,
        install: impl FnOnce(&Path) -> io::Result<Arc<AtomicBool>>,
    ) -> io::Result<()> {
        let directory = {
            let resources = self
                .resources
                .lock()
                .map_err(|_| io::Error::other("Startup resources are unavailable"))?;
            if resources.debug.is_some() {
                return Ok(());
            }
            resources
                .run
                .as_ref()
                .ok_or_else(|| io::Error::other("Log run is unavailable"))?
                .directory
                .clone()
        };
        let debug = install(&directory)?;
        let mut resources = self
            .resources
            .lock()
            .map_err(|_| io::Error::other("Startup resources are unavailable"))?;
        resources.debug = Some(debug);
        if let Some(warning) = resources
            .run
            .as_ref()
            .and_then(|run| run.prune_warning.as_ref())
        {
            log::warn!("{warning}");
        }
        Ok(())
    }

    pub(super) fn prepare(
        &self,
        app: &AppHandle,
        resolve: impl FnOnce() -> io::Result<StartupPaths>,
    ) -> io::Result<(StartupPaths, String, PathBuf, Arc<AtomicBool>, Payload)> {
        let mut resources = self
            .resources
            .lock()
            .map_err(|_| io::Error::other("Startup resources are unavailable"))?;
        if resources.paths.is_none() {
            let paths = resolve()?;
            if !paths.package_root.is_absolute()
                || !paths.resource_root.is_absolute()
                || !paths.data_root.is_absolute()
            {
                return Err(io::Error::other("Startup paths must be absolute"));
            }
            self.state
                .lock()
                .map_err(|_| io::Error::other("Startup state is unavailable"))?
                .paths(
                    Some(text(&paths.data_root.join("logs"))?),
                    Some(text(&paths.data_root.join("settings.toml"))?),
                );
            resources.paths = Some(paths);
        }
        let paths = resources.paths.as_ref().expect("resolved paths").clone();
        if resources.run.is_none() {
            let run = create_log_run(&paths.data_root)?;
            if let Some(warning) = &run.prune_warning {
                self.state
                    .lock()
                    .map_err(|_| io::Error::other("Startup state is unavailable"))?
                    .warn(warning.clone());
            }
            resources.run = Some(run);
        }
        drop(resources);
        self.register_native_logging(|directory| {
            let (builder, debug) = native_log_builder(directory, DebugLogging::Disabled);
            app.plugin(builder.build()).map_err(|error| {
                io::Error::other(format!("Cannot initialize native logging: {error}"))
            })?;
            Ok(debug)
        })?;
        let mut resources = self
            .resources
            .lock()
            .map_err(|_| io::Error::other("Startup resources are unavailable"))?;
        let run = resources.run.as_ref().expect("created log run");
        let id = run.id.clone();
        let directory = run.directory.clone();
        let debug = Arc::clone(resources.debug.as_ref().expect("initialized logger"));
        self.feedback.initialize_sounds(
            &paths.data_root,
            &paths
                .resource_root
                .join("app")
                .join("backend")
                .join("sounds"),
        );
        resources.package_info = None;
        let payload = payload::inspect(&paths.package_root, &paths.resource_root)?;
        payload::check_runtime_version(&payload.backend, &payload.bun_version, RUNTIME_TIMEOUT)?;
        resources.package_info =
            Some(payload::package_info(&payload).map_err(|error| error.to_string()));
        if let Err(error) = resources
            .run
            .as_ref()
            .expect("created log run")
            .set_package_identity(
                &payload,
                resources
                    .package_info
                    .as_ref()
                    .and_then(|result| result.as_ref().ok()),
            )
        {
            self.report_diagnostics_failure(format!("Cannot update log run manifest: {error}"))?;
        }
        Ok((paths, id, directory, debug, payload))
    }
}
