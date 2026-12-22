//! Native desktop application and its supporting lifecycle, backend, and feedback components.

#[cfg(all(test, windows))]
#[path = "../tests/common/temp.rs"]
mod test_temp;

#[cfg(all(test, windows))]
#[path = "../tests/common/deadlines.rs"]
mod test_deadlines;

/// Attachment metadata for frontend file selection.
#[cfg(windows)]
#[path = "files/attachment_file.rs"]
pub mod attachment_file;
/// Backend startup attempt and shutdown coordination.
#[cfg(windows)]
#[path = "backend/backend_attempt.rs"]
pub mod backend_attempt;
/// Backend child process management.
#[path = "backend/backend_child.rs"]
pub mod backend_child;
/// Desktop startup and connection selection.
#[cfg(windows)]
#[path = "lifecycle/bootstrap.rs"]
pub mod bootstrap;
/// Native clipboard integration.
#[cfg(windows)]
#[path = "files/clipboard.rs"]
pub mod clipboard;
/// Desktop backend connection selection.
#[path = "lifecycle/connection.rs"]
pub mod connection;
/// Length-prefixed backend control frames.
#[path = "backend/control/control_frame.rs"]
pub mod control_frame;
/// Backend control protocol messages.
#[path = "backend/control/control_message.rs"]
pub mod control_message;
/// Authenticated backend control pipe.
#[cfg(windows)]
#[path = "backend/control/control_pipe.rs"]
pub mod control_pipe;
/// Background backend control reader.
#[cfg(windows)]
#[path = "backend/control/control_reader.rs"]
pub mod control_reader;
/// Installed and portable application data roots.
#[path = "resources/data_root.rs"]
pub mod data_root;
/// Coordination between session deletion and shutdown.
#[cfg(windows)]
#[path = "lifecycle/deletion_gate.rs"]
pub mod deletion_gate;
/// Desktop backend lifecycle management.
#[cfg(windows)]
#[path = "lifecycle/desktop_runtime.rs"]
pub mod desktop_runtime;
/// Desktop application startup and shutdown.
#[cfg(windows)]
#[path = "lifecycle/desktop_startup.rs"]
pub mod desktop_startup;
#[cfg(windows)]
#[path = "lifecycle/ownership/desktop_switch.rs"]
mod desktop_switch;
/// Draft preservation during quit.
#[cfg(windows)]
#[path = "lifecycle/quit/draft_quit.rs"]
pub mod draft_quit;
/// Coordination of announcements and feedback.
#[path = "feedback/feedback_coordinator.rs"]
pub mod feedback_coordinator;
/// Delivery of desktop feedback.
#[cfg(windows)]
#[path = "feedback/delivery/feedback_delivery.rs"]
pub mod feedback_delivery;
/// Sequence numbers for ordered feedback.
#[path = "feedback/feedback_sequence.rs"]
pub mod feedback_sequence;
/// Desktop frontend commands and authorization.
#[cfg(windows)]
#[path = "frontend/frontend.rs"]
pub mod frontend;
/// Global announcement-repeat shortcut.
#[cfg(windows)]
#[path = "feedback/global_repeat.rs"]
pub mod global_repeat;
#[cfg(windows)]
#[path = "lifecycle/global_shortcut.rs"]
mod global_shortcut;
/// Per-run log directory management.
#[path = "diagnostics/log_runs.rs"]
pub mod log_runs;
/// Native logging configuration.
#[path = "diagnostics/native_logging.rs"]
pub mod native_logging;
/// Background draining of child-process output.
#[path = "backend/output_drain.rs"]
pub mod output_drain;
/// Bundled application payload validation.
#[path = "resources/payload.rs"]
pub mod payload;
#[cfg(windows)]
#[path = "lifecycle/ownership/process_identity.rs"]
mod process_identity;
/// Desktop quit coordination.
#[cfg(windows)]
#[path = "lifecycle/quit/quit.rs"]
pub mod quit;
/// Native file recycling.
#[cfg(windows)]
#[path = "files/recycle.rs"]
pub mod recycle;
/// Per-session desktop ownership marker.
#[cfg(windows)]
#[path = "lifecycle/ownership/session_owner.rs"]
pub mod session_owner;
/// Bundled and custom sound themes.
#[cfg(windows)]
#[path = "feedback/sounds/sound_themes.rs"]
pub mod sound_themes;
/// PCM WAV validation and parsing.
#[cfg(windows)]
#[path = "feedback/sounds/sound_wave.rs"]
pub mod sound_wave;
/// Native feedback sound playback.
#[cfg(windows)]
#[path = "feedback/sounds/sound_worker.rs"]
pub mod sound_worker;
/// Native speech delivery.
#[cfg(windows)]
#[path = "feedback/speech_worker.rs"]
pub mod speech_worker;
/// Backend startup handshake.
#[path = "backend/control/startup_handshake.rs"]
pub mod startup_handshake;
/// Startup ownership and existing-window discovery.
#[cfg(windows)]
#[path = "lifecycle/ownership/startup_owner.rs"]
pub mod startup_owner;
/// Backend startup state and snapshots.
#[path = "lifecycle/startup_state.rs"]
pub mod startup_state;
/// Supervision of the backend startup lifecycle.
#[cfg(windows)]
#[path = "lifecycle/startup_supervisor.rs"]
pub mod startup_supervisor;
/// Generation sound playback.
#[cfg(windows)]
#[path = "feedback/sounds/typing_wave.rs"]
pub mod typing_wave;
/// Generation sound worker.
#[cfg(windows)]
#[path = "feedback/sounds/typing_worker.rs"]
pub mod typing_worker;
/// Discovery of other application instances for updates.
#[cfg(windows)]
#[path = "updates/update_instances.rs"]
pub mod update_instances;
/// Application update checks and installation.
#[cfg(windows)]
#[path = "updates/updates.rs"]
pub mod updates;
/// Desktop owner-window registration and discovery.
#[cfg(windows)]
#[path = "lifecycle/ownership/window_owner.rs"]
pub mod window_owner;

/// Starts the desktop application.
///
/// # Panics
///
/// On non-Windows platforms, panics if the Tauri application cannot be started.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    if let Err(error) = desktop_startup::run() {
        desktop_startup::report_failure(&error.to_string());
        std::process::exit(1);
    }

    #[cfg(not(windows))]
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
