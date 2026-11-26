use std::{fs, path::Path};

pub fn write(path: &Path, root: &Path) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .canonicalize()
        .unwrap();
    let import = |path: &Path| {
        path.to_str()
            .unwrap()
            .strip_prefix(r"\\?\")
            .unwrap_or(path.to_str().unwrap())
            .to_owned()
    };
    fs::write(
        path,
        format!(
            r#"const {{ connectControlPipe }} = await import({pipe:?});
const {{ holdSessionOwner }} = await import({owner:?});
const {{ runOwnedBackend }} = await import({owned:?});
const {{ startBackendRuntime }} = await import({startup:?});
const [owner, path] = process.argv.slice(2);
const channel = await connectControlPipe(path);
await runOwnedBackend({{
  input: process.stdin,
  holdOwner: () => holdSessionOwner(owner),
  send: async (message) => {{
    if (message.type === "quit-state") {{
      await Bun.write({waiting:?}, "waiting");
      while (!(await Bun.file({release:?}).exists())) await Bun.sleep(10);
    }}
    if (message.type === "quit-canceled" && await Bun.file({stall_cancel:?}).exists()) {{
      await Bun.write({cancel_waiting:?}, "waiting");
      while (!(await Bun.file({cancel_release:?}).exists())) await Bun.sleep(10);
    }}
    await channel.send(message);
    if (message.type === "quit-canceled") await Bun.write({canceled:?}, "canceled");
  }},
  start: startBackendRuntime,
}});
await channel.close();"#,
            pipe = import(&source.join("control").join("pipe.ts")),
            owner = import(&source.join("control").join("session-owner.ts")),
            owned = import(&source.join("runtime").join("owned.ts")),
            startup = import(&source.join("runtime").join("startup.ts")),
            waiting = root.join("waiting").to_str().unwrap(),
            release = root.join("release").to_str().unwrap(),
            canceled = root.join("canceled").to_str().unwrap(),
            stall_cancel = root.join("stall-cancel").to_str().unwrap(),
            cancel_waiting = root.join("cancel-waiting").to_str().unwrap(),
            cancel_release = root.join("cancel-release").to_str().unwrap(),
        ),
    )
    .unwrap();
}
