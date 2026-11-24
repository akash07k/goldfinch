use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard, TryLockError},
};

use serde::Serialize;
use velopack::{UpdateCheck, UpdateInfo, UpdateManager, sources::GithubSource};

const REPOSITORY: &str = "https://github.com/akash07k/goldfinch";

struct AvailableUpdate {
    manager: UpdateManager,
    update: UpdateInfo,
    downloaded: bool,
}

#[derive(Default)]
pub struct Updates {
    available: Mutex<Option<AvailableUpdate>>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum CheckResult {
    NoUpdate,
    Available { version: String },
}

pub struct PreparedUpdate {
    manager: UpdateManager,
    update: UpdateInfo,
    package_root: PathBuf,
}

impl Updates {
    fn lock(&self) -> Result<MutexGuard<'_, Option<AvailableUpdate>>, String> {
        self.available.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => "Another update operation is already in progress.".into(),
            TryLockError::Poisoned(_) => "Update state is unavailable. Restart Goldfinch.".into(),
        })
    }

    pub fn check(&self) -> Result<CheckResult, String> {
        self.check_with(github_manager)
    }

    fn check_with(
        &self,
        create_manager: impl FnOnce() -> Result<UpdateManager, String>,
    ) -> Result<CheckResult, String> {
        let mut available = self.lock()?;
        *available = None;
        let manager = create_manager()?;
        if !manager.get_is_portable() {
            return Err("Updates are available only in the Velopack portable package.".into());
        }
        match manager
            .check_for_updates()
            .map_err(|error| format!("Cannot check GitHub Releases: {error}"))?
        {
            UpdateCheck::RemoteIsEmpty => Err(
                "No usable update feed was found in GitHub Releases. Check repository access and release assets."
                    .into(),
            ),
            UpdateCheck::NoUpdateAvailable => Ok(CheckResult::NoUpdate),
            UpdateCheck::UpdateAvailable(update) => {
                let version = update.TargetFullRelease.Version.clone();
                *available = Some(AvailableUpdate {
                    manager,
                    update: *update,
                    downloaded: false,
                });
                Ok(CheckResult::Available { version })
            }
        }
    }

    pub fn download(&self) -> Result<(), String> {
        let mut available = self.lock()?;
        let available = available
            .as_mut()
            .ok_or("Check for an update before downloading.")?;
        available
            .manager
            .download_updates(&available.update, None)
            .map_err(|error| format!("Cannot download the update: {error}"))?;
        available.downloaded = true;
        Ok(())
    }

    pub fn prepare_install(&self) -> Result<PreparedUpdate, String> {
        let available = self.lock()?;
        let available = available
            .as_ref()
            .filter(|update| update.downloaded)
            .ok_or("Download an update before installing it.")?;
        let executable =
            std::env::current_exe().map_err(|error| format!("Cannot locate Goldfinch: {error}"))?;
        let package_root = executable
            .parent()
            .and_then(|current| current.parent())
            .ok_or("Cannot locate the portable package.")?
            .to_path_buf();
        Ok(PreparedUpdate {
            manager: available.manager.clone(),
            update: available.update.clone(),
            package_root,
        })
    }
}

impl PreparedUpdate {
    pub fn launch(&self) -> Result<(), String> {
        crate::update_instances::ensure_no_other_instance(&self.package_root)
            .map_err(|error| format!("Cannot safely start the update: {error}"))?;
        self.manager
            .wait_exit_then_apply_updates(&self.update, false, true, Vec::<String>::new())
            .map_err(|error| format!("Cannot start the update: {error}"))
    }
}

fn github_manager() -> Result<UpdateManager, String> {
    UpdateManager::new(github_source(REPOSITORY), None, None)
        .map_err(|error| format!("Cannot initialize portable updates: {error}"))
}

fn github_source(repository: &str) -> GithubSource {
    GithubSource::new(repository, None, false)
}

#[cfg(test)]
#[path = "updates_tests.rs"]
pub(crate) mod tests;
