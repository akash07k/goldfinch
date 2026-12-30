import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";
import { acquireBuildLock } from "./lock";
import { stageEmbeddedFrontend, stagePortable, stageResources } from "./stage";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeTestDirectory(root);
});

it("combines frontend and bootstrap assets without overwriting either", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-embedded-test-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  const bootstrap = join(root, "bootstrap");
  const destination = join(root, "embedded");
  await mkdir(join(frontend, "assets"), { recursive: true });
  await mkdir(bootstrap);
  await writeFile(join(frontend, "index.html"), "frontend");
  await writeFile(join(frontend, "assets", "app.js"), "script");
  await writeFile(join(bootstrap, "bootstrap.html"), "bootstrap");
  await stageEmbeddedFrontend(destination, frontend, bootstrap);
  expect(await readFile(join(destination, "index.html"), "utf8")).toBe("frontend");
  expect(await readFile(join(destination, "assets", "app.js"), "utf8")).toBe("script");
  expect(await readFile(join(destination, "bootstrap.html"), "utf8")).toBe("bootstrap");
  await writeFile(join(bootstrap, "index.html"), "conflict");
  await rejects(stageEmbeddedFrontend(join(root, "conflict"), frontend, bootstrap));
});

it("replaces generated package files without touching portable data", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-package-test-"));
  fixtures.push(root);
  const input = join(root, "input");
  const destination = join(root, "package");
  await mkdir(join(input, "theme"), { recursive: true });
  await mkdir(join(input, "sounds", "finch"), { recursive: true });
  await mkdir(join(input, "frontend", "assets"), { recursive: true });
  await mkdir(join(destination, "data"), { recursive: true });
  await mkdir(join(destination, "app"), { recursive: true });
  await mkdir(join(destination, "app", "frontend"));
  await mkdir(join(destination, "theme"), { recursive: true });
  await mkdir(join(destination, "runtime"), { recursive: true });
  await mkdir(join(destination, "node_modules"), { recursive: true });
  await mkdir(join(destination, "obsolete-generated"), { recursive: true });
  await writeFile(join(input, "shell.exe"), "shell");
  await writeFile(join(input, "backend.exe"), "backend");
  await writeFile(join(input, "prism.dll"), "speech");
  await writeFile(join(input, "license"), "license");
  await writeFile(join(input, "credits"), "credits");
  await writeFile(join(input, "theme", "dark.json"), "theme");
  await writeFile(join(input, "sounds", "finch", "stop.wav"), "sound");
  await writeFile(join(input, "frontend", "index.html"), "new frontend");
  await writeFile(join(input, "frontend", "assets", "app.js"), "script");
  await writeFile(join(input, "photon.wasm"), "wasm");
  await writeFile(join(input, "diagnostics-map.json"), '{"formatVersion":1,"assets":[]}');
  await writeFile(join(destination, "data", "settings.toml"), "keep");
  await writeFile(join(destination, "app", "stale"), "remove");
  await writeFile(join(destination, "app", "frontend", "index.html"), "old frontend");
  await writeFile(join(destination, "theme", "stale.json"), "remove");
  await writeFile(join(destination, "package.json"), "old Pi metadata");
  await writeFile(join(destination, "llama-provider.js"), "old provider");
  await writeFile(join(destination, "photon_rs_bg.wasm"), "old wasm");
  await writeFile(join(destination, "app", "manifest.json"), "old manifest");
  await writeFile(join(destination, "Goldfinch.exe"), "old shell");
  const resources = join(root, "resources");
  const nativeOutput = join(root, "native-output");
  await stageResources(resources, [
    { name: join("app", "backend", "sounds"), path: join(input, "sounds") },
    { name: join("app", "frontend"), path: join(input, "frontend") },
    { name: join("app", "diagnostics-map.json"), path: join(input, "diagnostics-map.json") },
    { name: join("pi", "theme"), path: join(input, "theme") },
    { name: join("photon", "photon_rs_bg.wasm"), path: join(input, "photon.wasm") },
  ]);
  await cp(resources, nativeOutput, { recursive: true });
  await writeFile(join(nativeOutput, "pi", "theme", "dark.json"), "tauri theme");
  await writeFile(join(nativeOutput, "pi", "theme", "stale.json"), "stale");
  const artifacts = {
    shell: join(input, "shell.exe"),
    backend: join(input, "backend.exe"),
    speech: join(input, "prism.dll"),
    resources: { template: resources, output: nativeOutput },
    license: join(input, "license"),
    credits: join(input, "credits"),
    appVersion: "0.1.0",
    bunVersion: "1.5.0",
  };
  await rejects(stagePortable(destination, { ...artifacts, backend: join(input, "missing.exe") }));
  await rejects(
    stageResources(join(root, "missing"), [
      { name: "missing", path: join(input, "missing-asset") },
    ]),
  );
  await rejects(
    stagePortable(destination, {
      ...artifacts,
      resources: { template: resources, output: join(root, "missing-output") },
    }),
  );
  await rejects(
    stagePortable(destination, {
      ...artifacts,
      license: join(input, "missing-license"),
    }),
  );
  await rejects(stagePortable(destination, { ...artifacts, credits: join(input, "missing") }));
  expect(await readFile(join(destination, "Goldfinch.exe"), "utf8")).toBe("old shell");
  expect(await readFile(join(destination, "app", "manifest.json"), "utf8")).toBe("old manifest");
  expect(await readFile(join(destination, "app", "stale"), "utf8")).toBe("remove");
  await stagePortable(destination, artifacts);
  expect(await readFile(join(destination, "data", "settings.toml"), "utf8")).toBe("keep");
  expect(await Bun.file(join(destination, "app", "stale")).exists()).toBe(false);
  expect(await readFile(join(destination, "Goldfinch.exe"), "utf8")).toBe("shell");
  expect(await readFile(join(destination, "backend.exe"), "utf8")).toBe("backend");
  expect(await readFile(join(destination, "speech", "prism.dll"), "utf8")).toBe("speech");
  expect(await readFile(join(destination, "pi", "theme", "dark.json"), "utf8")).toBe("tauri theme");
  expect(await Bun.file(join(destination, "pi", "theme", "stale.json")).exists()).toBe(false);
  await rejects(stat(join(destination, "theme")), { code: "ENOENT" });
  await rejects(stat(join(destination, "package.json")), { code: "ENOENT" });
  await rejects(stat(join(destination, "llama-provider.js")), { code: "ENOENT" });
  await rejects(stat(join(destination, "photon_rs_bg.wasm")), { code: "ENOENT" });
  expect(
    await readFile(join(destination, "app", "backend", "sounds", "finch", "stop.wav"), "utf8"),
  ).toBe("sound");
  expect(await readFile(join(destination, "photon", "photon_rs_bg.wasm"), "utf8")).toBe("wasm");
  expect(await readFile(join(destination, "app", "frontend", "index.html"), "utf8")).toBe(
    "new frontend",
  );
  expect(await readFile(join(destination, "app", "frontend", "assets", "app.js"), "utf8")).toBe(
    "script",
  );
  expect(await readFile(join(destination, "app", "diagnostics-map.json"), "utf8")).toBe(
    '{"formatVersion":1,"assets":[]}',
  );
  await rejects(stat(join(destination, "runtime")), { code: "ENOENT" });
  await rejects(stat(join(destination, "node_modules")), { code: "ENOENT" });
  await rejects(stat(join(destination, "obsolete-generated")), { code: "ENOENT" });
  expect(await Bun.file(join(destination, "portable")).exists()).toBe(true);
  expect(await readFile(join(destination, "LICENSE"), "utf8")).toBe("license");
  expect(await readFile(join(destination, "CREDITS.md"), "utf8")).toBe("credits");
  expect(JSON.parse(await readFile(join(destination, "app", "manifest.json"), "utf8"))).toEqual({
    formatVersion: 1,
    nativeApiVersion: 1,
    appVersion: "0.1.0",
    bunVersion: "1.5.0",
  });

  const releasePayload = join(root, "release-payload");
  await stagePortable(releasePayload, artifacts);
  expect(await Bun.file(join(releasePayload, "Goldfinch.exe")).exists()).toBe(true);
  expect(await readFile(join(releasePayload, "CREDITS.md"), "utf8")).toBe("credits");
  await rejects(stat(join(releasePayload, "data")), { code: "ENOENT" });
  expect(await readFile(join(destination, "data", "settings.toml"), "utf8")).toBe("keep");

  await rm(join(destination, "Goldfinch.exe"));
  await mkdir(join(destination, "Goldfinch.exe"));
  await rejects(stagePortable(destination, artifacts));
  expect(await Bun.file(join(destination, "app", "manifest.json")).exists()).toBe(false);
  expect(await readFile(join(destination, "data", "settings.toml"), "utf8")).toBe("keep");
  await rm(join(destination, "Goldfinch.exe"), { recursive: true });
  await stagePortable(destination, artifacts);
  expect(await Bun.file(join(destination, "app", "manifest.json")).exists()).toBe(true);
});

it("rejects overlapping package builds and releases the lock", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-build-lock-test-"));
  fixtures.push(root);
  const path = join(root, "dist", ".goldfinch-build.lock");
  const release = await acquireBuildLock(path);
  await rejects(acquireBuildLock(path), /already running or left a stale lock/);
  await release();
  const releaseAgain = await acquireBuildLock(path);
  await releaseAgain();
});

async function copyBuildScripts(root: string) {
  const tools = join(root, "tools");
  await mkdir(tools);
  await cp(import.meta.dir, join(tools, "portable"), { recursive: true });
  await cp(join(import.meta.dir, "..", "standalone"), join(tools, "standalone"), {
    recursive: true,
  });
  return tools;
}

it("rejects a standalone build while another package build holds the lock", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-lock-test-"));
  fixtures.push(root);
  const tools = await copyBuildScripts(root);
  const release = await acquireBuildLock(join(root, "dist", ".goldfinch-build.lock"));
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-install",
        join(tools, "standalone", "build.ts"),
        "--output",
        join(root, "output"),
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const stderr = new Response(child.stderr).text();
    expect(await child.exited).not.toBe(0);
    expect(await stderr).toContain("A Goldfinch package build is already running");
    expect(await Bun.file(join(root, "output")).exists()).toBe(false);
  } finally {
    await release();
  }
});

it("allows an existing standalone output to reach the build lock without changing its data", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-rebuild-test-"));
  fixtures.push(root);
  const tools = await copyBuildScripts(root);
  const output = join(root, "output");
  await mkdir(join(output, "data"), { recursive: true });
  await writeFile(join(output, "data", "draft"), "keep");
  const release = await acquireBuildLock(join(root, "dist", ".goldfinch-build.lock"));
  try {
    const child = Bun.spawn(
      [process.execPath, "--no-install", join(tools, "standalone", "build.ts"), "--output", output],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const stderr = new Response(child.stderr).text();
    expect(await child.exited).not.toBe(0);
    expect(await stderr).toContain("A Goldfinch package build is already running");
    expect(await readFile(join(output, "data", "draft"), "utf8")).toBe("keep");
  } finally {
    await release();
  }
});
