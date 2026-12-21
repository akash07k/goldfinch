import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { stageEmbeddedFrontend } from "./portable/stage";

const root = resolve(import.meta.dir, "..");
if (process.platform !== "win32") throw new Error("The embedded frontend test requires Windows.");
if (process.env.TAURI_CONFIG !== undefined) {
  throw new Error("Unset TAURI_CONFIG before running the embedded frontend test.");
}

const target = join(root, "target");
await mkdir(target, { recursive: true });
const temporary = await mkdtemp(join(target, "goldfinch-embedded-"));
try {
  const frontend = join(temporary, "frontend");
  await stageEmbeddedFrontend(
    frontend,
    join(root, "apps", "web", "dist"),
    join(root, "apps", "desktop", "src-tauri", "bootstrap"),
  );
  const child = Bun.spawn(
    [
      "cargo",
      "test",
      "--locked",
      "--offline",
      "-p",
      "goldfinch",
      "--features",
      "custom-protocol",
      "--test",
      "embedded_bridge",
      "embedded_frontend_connects_and_recovers",
      "--",
      "--ignored",
      "--exact",
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        TAURI_CONFIG: JSON.stringify({
          build: {
            frontendDist: relative(join(root, "apps", "desktop", "src-tauri"), frontend),
          },
        }),
      },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  const status = await child.exited;
  if (status !== 0) throw new Error(`The embedded frontend test failed with exit code ${status}.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
