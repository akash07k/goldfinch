#[cfg(windows)]
#[path = "files/attachment_file.rs"]
pub mod attachment_file;
#[cfg(windows)]
#[path = "backend/backend_attempt.rs"]
pub mod backend_attempt;
#[path = "backend/backend_child.rs"]
pub mod backend_child;
#[cfg(windows)]
#[path = "lifecycle/bootstrap.rs"]
pub mod bootstrap;
#[cfg(windows)]
#[path = "files/clipboard.rs"]
pub mod clipboard;
#[path = "lifecycle/connection.rs"]
pub mod connection;
#[path = "backend/control/control_frame.rs"]
pub mod control_frame;
#[path = "backend/control/control_message.rs"]
pub mod control_message;
#[cfg(windows)]
#[path = "backend/control/control_pipe.rs"]
pub mod control_pipe;
#[cfg(windows)]
#[path = "backend/control/control_reader.rs"]
pub mod control_reader;
#[path = "resources/data_root.rs"]
pub mod data_root;
#[cfg(windows)]
#[path = "lifecycle/deletion_gate.rs"]
pub mod deletion_gate;
#[cfg(windows)]
#[path = "lifecycle/desktop_runtime.rs"]
pub mod desktop_runtime;
#[cfg(windows)]
#[path = "lifecycle/desktop_startup.rs"]
pub mod desktop_startup;
#[cfg(windows)]
#[path = "lifecycle/quit/draft_quit.rs"]
pub mod draft_quit;
#[path = "feedback/feedback_coordinator.rs"]
pub mod feedback_coordinator;
#[cfg(windows)]
#[path = "feedback/delivery/feedback_delivery.rs"]
pub mod feedback_delivery;
#[path = "feedback/feedback_sequence.rs"]
pub mod feedback_sequence;
#[cfg(windows)]
#[path = "frontend/frontend.rs"]
pub mod frontend;
#[cfg(windows)]
#[path = "feedback/global_repeat.rs"]
pub mod global_repeat;
#[path = "diagnostics/log_runs.rs"]
pub mod log_runs;
#[path = "diagnostics/native_logging.rs"]
pub mod native_logging;
#[path = "backend/output_drain.rs"]
pub mod output_drain;
#[path = "resources/payload.rs"]
pub mod payload;
#[cfg(windows)]
#[path = "lifecycle/quit/quit.rs"]
pub mod quit;
#[cfg(windows)]
#[path = "files/recycle.rs"]
pub mod recycle;
#[cfg(windows)]
#[path = "lifecycle/ownership/session_owner.rs"]
pub mod session_owner;
#[cfg(windows)]
#[path = "feedback/sounds/sound_themes.rs"]
pub mod sound_themes;
#[cfg(windows)]
#[path = "feedback/sounds/sound_wave.rs"]
pub mod sound_wave;
#[cfg(windows)]
#[path = "feedback/sounds/sound_worker.rs"]
pub mod sound_worker;
#[cfg(windows)]
#[path = "feedback/speech_worker.rs"]
pub mod speech_worker;
#[path = "backend/control/startup_handshake.rs"]
pub mod startup_handshake;
#[cfg(windows)]
#[path = "lifecycle/ownership/startup_owner.rs"]
pub mod startup_owner;
#[path = "lifecycle/startup_state.rs"]
pub mod startup_state;
#[cfg(windows)]
#[path = "lifecycle/startup_supervisor.rs"]
pub mod startup_supervisor;
#[cfg(windows)]
#[path = "feedback/sounds/typing_wave.rs"]
pub mod typing_wave;
#[cfg(windows)]
#[path = "feedback/sounds/typing_worker.rs"]
pub mod typing_worker;
#[cfg(windows)]
#[path = "updates/update_instances.rs"]
pub mod update_instances;
#[cfg(windows)]
#[path = "updates/updates.rs"]
pub mod updates;
#[cfg(windows)]
#[path = "lifecycle/ownership/window_owner.rs"]
pub mod window_owner;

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
