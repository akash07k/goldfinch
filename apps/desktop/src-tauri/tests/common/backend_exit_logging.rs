use super::*;
use log::{Level, LevelFilter, Log, Metadata, Record};

struct Capture(Mutex<Vec<String>>);

impl Log for Capture {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        metadata.level() <= Level::Error
    }

    fn log(&self, record: &Record<'_>) {
        if self.enabled(record.metadata()) && record.target() == "goldfinch::backend" {
            self.0
                .lock()
                .expect("log capture mutex must not be poisoned")
                .push(record.args().to_string());
        }
    }

    fn flush(&self) {}
}

static CAPTURE: Capture = Capture(Mutex::new(Vec::new()));

#[test]
fn records_unexpected_exit_after_readiness_without_child_output() {
    log::set_logger(&CAPTURE).unwrap();
    log::set_max_level(LevelFilter::Error);
    let (root, _owner, mut launch) = fixture();
    let script = root.join("exit-fixture.ts");
    let trigger = root.join("exit-trigger");
    delayed_backend::write(&script, &root);
    let source = fs::read_to_string(&script).unwrap();
    let insertion = format!(
        r#"await channel.send(message);
    if (message.type === "ready") setInterval(async () => {{
      if (await Bun.file({:?}).exists()) {{
        console.error("private-child-output");
        process.exit(17);
      }}
    }}, 10);"#,
        trigger.to_str().unwrap()
    );
    assert!(source.contains("await channel.send(message);"));
    fs::write(
        &script,
        source.replace("await channel.send(message);", &insertion),
    )
    .unwrap();
    launch.arguments = vec!["--no-install".into(), script.into_os_string()];

    let (state, _shutdown, worker) = ready_supervisor(launch);
    fs::write(&trigger, "exit").unwrap();
    worker.join().unwrap().unwrap();
    let phase = state.lock().unwrap().snapshot().phase;
    let records = CAPTURE.0.lock().unwrap().clone();
    fs::remove_dir_all(&root).unwrap();
    assert_eq!(phase, StartupPhase::Error);
    let exit = records
        .iter()
        .find(|record| {
            record.contains("Backend exited unexpectedly") && record.contains("code=Some(17)")
        })
        .expect("missing unexpected-exit diagnostic");
    assert!(exit.contains("phase=Ready"), "{exit}");
    assert!(exit.contains("code=Some(17)"), "{exit}");
    assert!(!exit.contains("private-child-output"));
    assert!(!exit.contains(root.to_str().unwrap()));
}
