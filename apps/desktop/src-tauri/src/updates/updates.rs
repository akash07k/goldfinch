use std::{
    fmt,
    path::PathBuf,
    sync::{Mutex, MutexGuard, TryLockError},
};

use serde::Serialize;
use velopack::{UpdateCheck, UpdateInfo, UpdateManager, sources::GithubSource};

const REPOSITORY: &str = "https://github.com/akash07k/goldfinch";

#[derive(Clone, Copy)]
enum ReleaseEligibility {
    Stable,
    IncludePrereleases,
}

struct AvailableUpdate {
    manager: UpdateManager,
    update: UpdateInfo,
    downloaded: bool,
}

/// Coordinates checks, downloads, and preparation of portable updates.
#[derive(Default)]
pub struct Updates {
    available: Mutex<Option<AvailableUpdate>>,
}

impl fmt::Debug for Updates {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Updates").finish_non_exhaustive()
    }
}

/// Result of checking for a portable update.
#[derive(Debug, Serialize)]
#[expect(
    clippy::exhaustive_enums,
    reason = "The existing public enum must remain exhaustively matchable."
)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum CheckResult {
    /// No newer version is available.
    NoUpdate,
    /// A newer version can be downloaded.
    Available {
        /// Version of the available release.
        version: String,
        /// Markdown notes for the selected release, or an empty string when unavailable.
        notes: String,
    },
}

/// Downloaded update ready for a guarded installation attempt.
pub struct PreparedUpdate {
    manager: UpdateManager,
    update: UpdateInfo,
    package_root: PathBuf,
}

impl fmt::Debug for PreparedUpdate {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PreparedUpdate")
            .field("package_root", &self.package_root)
            .finish_non_exhaustive()
    }
}

impl Updates {
    fn lock(&self) -> Result<MutexGuard<'_, Option<AvailableUpdate>>, String> {
        self.available.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => "Another update operation is already in progress.".into(),
            TryLockError::Poisoned(_) => "Update state is unavailable. Restart Goldfinch.".into(),
        })
    }

    /// Checks GitHub Releases for a newer portable version.
    ///
    /// Without an explicit choice, prerelease eligibility follows the installed version.
    ///
    /// # Errors
    ///
    /// Returns an error if another update operation is active, the package is not
    /// portable, or the update manager or release feed cannot be accessed.
    pub fn check(&self, include_prerelease: Option<bool>) -> Result<CheckResult, String> {
        self.check_with(include_prerelease, github_manager)
    }

    fn check_with(
        &self,
        include_prerelease: Option<bool>,
        create_manager: impl Fn(ReleaseEligibility) -> Result<UpdateManager, String>,
    ) -> Result<CheckResult, String> {
        let mut available = self.lock()?;
        *available = None;
        let eligibility = if include_prerelease == Some(true) {
            ReleaseEligibility::IncludePrereleases
        } else {
            ReleaseEligibility::Stable
        };
        let manager = create_manager(eligibility)?;
        let manager =
            if include_prerelease.is_none() && !manager.get_current_version().pre.is_empty() {
                create_manager(ReleaseEligibility::IncludePrereleases)?
            } else {
                manager
            };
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
                let notes = update.TargetFullRelease.NotesMarkdown.clone();
                *available = Some(AvailableUpdate {
                    manager,
                    update: *update,
                    downloaded: false,
                });
                Ok(CheckResult::Available { version, notes })
            }
        }
    }

    /// Downloads the update found by the most recent check.
    ///
    /// # Errors
    ///
    /// Returns an error if update state is unavailable, no update was found,
    /// or the download fails.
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

    /// Prepares an already downloaded update for installation.
    ///
    /// # Errors
    ///
    /// Returns an error if update state is unavailable, no update has been
    /// downloaded, or the portable package location cannot be determined.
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
    /// Starts the update after confirming no other application instance is active.
    ///
    /// # Errors
    ///
    /// Returns an error if another instance is active or the updater cannot start.
    pub fn launch(&self) -> Result<(), String> {
        crate::update_instances::ensure_no_other_instance(&self.package_root)
            .map_err(|error| format!("Cannot safely start the update: {error}"))?;
        self.manager
            .wait_exit_then_apply_updates(&self.update, false, true, Vec::<String>::new())
            .map_err(|error| format!("Cannot start the update: {error}"))
    }
}

fn github_manager(eligibility: ReleaseEligibility) -> Result<UpdateManager, String> {
    UpdateManager::new(github_source(REPOSITORY, eligibility), None, None)
        .map_err(|error| format!("Cannot initialize portable updates: {error}"))
}

fn github_source(repository: &str, eligibility: ReleaseEligibility) -> GithubSource {
    GithubSource::new(
        repository,
        None,
        matches!(eligibility, ReleaseEligibility::IncludePrereleases),
    )
}

#[cfg(test)]
#[path = "updates_tests.rs"]
pub(crate) mod tests;
