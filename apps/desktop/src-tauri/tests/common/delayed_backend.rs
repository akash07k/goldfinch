use std::{fs, path::Path};

pub(super) fn write(path: &Path, root: &Path) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .canonicalize()
        .expect("backend source directory must exist");
    let import = |path: &Path| {
        let value = path.to_str().expect("backend source path must be UTF-8");
        value.strip_prefix(r"\\?\").unwrap_or(value).to_owned()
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
            waiting = root
                .join("waiting")
                .to_str()
                .expect("waiting path must be UTF-8"),
            release = root
                .join("release")
                .to_str()
                .expect("release path must be UTF-8"),
            canceled = root
                .join("canceled")
                .to_str()
                .expect("canceled path must be UTF-8"),
            stall_cancel = root
                .join("stall-cancel")
                .to_str()
                .expect("stall path must be UTF-8"),
            cancel_waiting = root
                .join("cancel-waiting")
                .to_str()
                .expect("cancel waiting path must be UTF-8"),
            cancel_release = root
                .join("cancel-release")
                .to_str()
                .expect("cancel release path must be UTF-8"),
        ),
    )
    .expect("write delayed backend fixture");
}
