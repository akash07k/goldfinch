import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseVersion, releaseNotes } from "../release/notes";
import { compileBackend } from "./compile";
import { compactDiagnosticsMaps } from "./diagnostics-map";
import { inspectReleaseFeed, velopackPackArguments } from "./feed";
import { acquireBuildLock } from "./lock";
import { packageResources } from "./resources";
import { stageEmbeddedFrontend, stagePortable, stageResources } from "./stage";
import {
  cargoTargetDirectory,
  readAppVersion,
  releaseBuildEnvironment,
  validateWorkspace,
} from "./workspace";

const root = resolve(import.meta.dir, "..", "..");
const bunVersion = "1.5.0";
const args = Bun.argv.slice(2);
if (
  args.some((arg) => arg !== "--debug" && arg !== "--velopack") ||
  new Set(args).size !== args.length
) {
  throw new Error("Usage: bun tools\\portable\\build.ts [--debug] [--velopack]");
}
const debug = args.includes("--debug");
const velopack = args.includes("--velopack");
if (Bun.version !== bunVersion) {
  throw new Error(`Portable build requires Bun ${bunVersion}; running ${Bun.version}.`);
}
if (process.env.TAURI_CONFIG !== undefined) {
  throw new Error("Unset TAURI_CONFIG before building the portable package.");
}

const releaseLock = await acquireBuildLock(join(root, "dist", ".goldfinch-build.lock"));
try {
  await build();
} finally {
  await releaseLock();
}

async function build() {
  async function run(command: string, args: string[], env = process.env) {
    const child = Bun.spawn([command, ...args], {
      cwd: root,
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    const status = await child.exited;
    if (status !== 0) throw new Error(`${command} failed with exit code ${status}`);
  }

  async function json(path: string) {
    return JSON.parse(await readFile(join(root, path), "utf8"));
  }

  const version = await readAppVersion(root);
  let vpk: string | null = null;
  let releaseOutput: string | null = null;
  let previous: string | undefined;
  let releaseNotesText = "";
  if (velopack) {
    releaseNotesText = releaseNotes(
      await readFile(join(root, "CHANGELOG.md"), "utf8"),
      version,
      true,
    );
    vpk = Bun.which("vpk");
    if (!vpk) throw new Error("Velopack CLI 1.2.161 is required on PATH.");
    const help = Bun.spawn([vpk, "--skip-updates", "--help"], {
      cwd: root,
      stdout: "pipe",
      stderr: "inherit",
    });
    const text = await new Response(help.stdout).text();
    if ((await help.exited) !== 0 || !text.includes("Velopack CLI 1.2.161,")) {
      throw new Error("Velopack CLI 1.2.161 is required on PATH.");
    }
    releaseOutput = join(
      root,
      "dist",
      debug ? "debug-velopack" : "velopack",
      parseVersion(version).prerelease ? "prerelease" : "stable",
    );
    const full = join(releaseOutput, `Goldfinch-${version.split("+")[0]}-full.nupkg`);
    try {
      await access(full);
      throw new Error(`The Velopack package already exists: ${full}`);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    previous = await inspectReleaseFeed(releaseOutput, version, "before");
  }

  await validateWorkspace(root);
  const buildOptions = debug ? ["--no-cache"] : [];
  await run(process.execPath, [
    "x",
    "--no-install",
    "vp",
    "run",
    ...buildOptions,
    "contracts#build",
  ]);
  await run(process.execPath, ["x", "--no-install", "vp", "run", "--no-cache", "web#build"], {
    ...process.env,
    GOLDFINCH_DIAGNOSTICS_MAP: "1",
  });
  const diagnosticsMap = join(root, "target", "frontend-diagnostics-map.json");
  await compactDiagnosticsMaps(join(root, "apps", "web", "dist"), diagnosticsMap);
  const backendDirectory = join(root, "target", debug ? "debug-backend" : "portable-backend");
  const compiled = await compileBackend(root, backendDirectory);
  const rustc = Bun.spawn(["rustc", "--print", "host-tuple"], {
    cwd: root,
    stdout: "pipe",
    stderr: "inherit",
  });
  const target = (await new Response(rustc.stdout).text()).trim();
  if ((await rustc.exited) !== 0 || !/^[a-zA-Z0-9_-]+$/.test(target)) {
    throw new Error("Cannot determine the Rust host target for the backend sidecar.");
  }
  if (velopack && target !== "x86_64-pc-windows-msvc") {
    throw new Error("The Velopack portable build requires the Windows x64 MSVC target.");
  }
  const sidecarDirectory = join(root, "target", "tauri-sidecar");
  await mkdir(sidecarDirectory, { recursive: true });
  await copyFile(compiled.backend, join(sidecarDirectory, `backend-${target}.exe`));
  const packageConfig = await json("apps\\desktop\\src-tauri\\tauri.package.conf.json");
  const cargoTarget = cargoTargetDirectory(root, process.env);
  const nativeOutput = debug ? join(cargoTarget, "debug") : join(cargoTarget, target, "release");
  const packageInputs = await mkdtemp(join(root, "target", "goldfinch-package-input-"));
  const embeddedFrontend = join(packageInputs, "frontend");
  const resources = join(packageInputs, "resources");
  try {
    await stageEmbeddedFrontend(
      embeddedFrontend,
      join(root, "apps", "web", "dist"),
      join(root, "apps", "desktop", "src-tauri", "bootstrap"),
    );
    await mkdir(resources);
    await stageResources(resources, [
      ...packageResources(root, compiled, join("app", "backend", "sounds")),
      { name: join("app", "frontend"), path: join(root, "apps", "web", "dist") },
      { name: join("app", "diagnostics-map.json"), path: diagnosticsMap },
    ]);
    const configDirectory = join(root, "apps", "desktop", "src-tauri");
    packageConfig.build = {
      frontendDist: relative(configDirectory, embeddedFrontend),
    };
    packageConfig.bundle.resources = {
      [`${relative(configDirectory, resources).replaceAll("\\", "/")}/`]: "",
    };
    const cargoEnv = { ...process.env, TAURI_CONFIG: JSON.stringify(packageConfig) };
    const releaseEnv =
      !debug && target.endsWith("-pc-windows-msvc")
        ? releaseBuildEnvironment(cargoEnv, [
            homedir(),
            tmpdir(),
            root,
            cargoTarget,
            ...(process.env.CARGO_HOME ? [resolve(root, process.env.CARGO_HOME)] : []),
            ...(process.env.RUSTUP_HOME ? [resolve(root, process.env.RUSTUP_HOME)] : []),
          ])
        : cargoEnv;
    await run(
      "cargo",
      [
        "build",
        "--target-dir",
        cargoTarget,
        // A debug build without --target reuses what tests and Clippy already compiled.
        ...(debug ? [] : ["--target", target, "--release", "--features", "custom-protocol"]),
        "--locked",
        "--offline",
        "-p",
        "goldfinch",
      ],
      releaseEnv,
    );
    const destination = velopack
      ? join(packageInputs, "payload")
      : join(root, "dist", debug ? "debug" : "portable", "Goldfinch");
    await stagePortable(destination, {
      shell: join(nativeOutput, "goldfinch.exe"),
      backend: join(nativeOutput, "backend.exe"),
      speech: join(nativeOutput, "speech", "prism.dll"),
      resources: { template: resources, output: nativeOutput },
      license: join(root, "LICENSE"),
      credits: join(root, "CREDITS.md"),
      appVersion: version,
      bunVersion,
    });
    if (vpk && releaseOutput) {
      const notes = join(packageInputs, "release-notes.md");
      await writeFile(notes, releaseNotesText);
      await run(vpk, [
        "--skip-updates",
        ...velopackPackArguments(version, destination, releaseOutput, notes),
      ]);
      await inspectReleaseFeed(releaseOutput, version, "after", previous);
      console.log(`Velopack ${debug ? "debug" : "portable"} releases: ${releaseOutput}`);
    } else {
      console.log(`${debug ? "Debug" : "Portable"} package: ${destination}`);
    }
  } finally {
    await rm(packageInputs, { recursive: true, force: true });
  }
}
