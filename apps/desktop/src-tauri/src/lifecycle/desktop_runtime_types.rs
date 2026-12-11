use std::path::PathBuf;

/// Resolved roots needed to start the desktop backend.
#[derive(Clone, Debug)]
pub struct StartupPaths {
    /// Root of the installed package.
    pub package_root: PathBuf,
    /// Root containing bundled resources.
    pub resource_root: PathBuf,
    /// Root containing user data.
    pub data_root: PathBuf,
}

/// A session deletion reservation held by the backend.
pub struct DeletionReservation {
    pub(super) id: String,
    pub(super) token: String,
}

impl std::fmt::Debug for DeletionReservation {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("DeletionReservation")
            .finish_non_exhaustive()
    }
}
