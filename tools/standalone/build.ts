import { copyFile, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileBackend } from "../portable/compile";
import { acquireBuildLock } from "../portable/lock";
import { packageResources } from "../portable/resources";
import { stageResources } from "../portable/stage";
import { validateWorkspace } from "../portable/workspace";
import { publishStandalone } from "./stage";

const root = resolve(import.meta.dir, "..", "..");
const { values } = parseArgs({
  args: Bun.argv.slice(2),
  strict: true,
  options: { output: { type: "string" }, target: { type: "string" } },
});
const target = values.target;
if (target !== undefined && target !== "linux-x64") {
  throw new Error("The supported standalone cross-compilation target is linux-x64.");
}
const crossTarget = target === "linux-x64" ? target : undefined;
const destination = values.output ?? join(root, "dist", "standalone");
if (!isAbsolute(destination)) throw new Error("The output path must be absolute.");
if (Bun.version !== "1.5.0") throw new Error("Standalone builds require Bun 1.5.0.");
const releaseLock = await acquireBuildLock(join(root, "dist", ".goldfinch-build.lock"));
try {
  await build();
} finally {
  await releaseLock();
}

async function build() {
  await validateWorkspace(root);
  for (const task of ["contracts#build", "web#build"]) {
    const child = Bun.spawn([process.execPath, "x", "--no-install", "vp", "run", task], {
      cwd: root,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    const status = await child.exited;
    if (status !== 0) throw new Error(`${task} failed with exit code ${status}`);
  }

  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(dirname(destination), ".goldfinch-standalone-"));
  try {
    const temporary = await mkdtemp(join(tmpdir(), "goldfinch-standalone-build-"));
    try {
      const compiled = await compileBackend(root, temporary, "standalone", crossTarget);
      const executable =
        !crossTarget && process.platform === "win32"
          ? "goldfinch-backend.exe"
          : "goldfinch-backend";
      await copyFile(compiled.backend, join(stage, executable));
      await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
      await copyFile(join(root, "CREDITS.md"), join(stage, "CREDITS.md"));
      await cp(join(root, "apps", "web", "dist"), join(stage, "web"), { recursive: true });
      await stageResources(stage, packageResources(root, compiled, "sounds"));
      await publishStandalone(stage, destination, executable);
      console.log(`Standalone package: ${destination}`);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
