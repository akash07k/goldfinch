import { afterEach, it } from "bun:test";
import { rejects, strictEqual, throws } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { testTempRoot } from "../test-temp";
import {
  cargoTargetDirectory,
  readAppVersion,
  releaseBuildEnvironment,
  validateWorkspace,
} from "./workspace";

const fixtures: string[] = [];

it("uses the configured Cargo output directory relative to the workspace", () => {
  const root = resolve("fixture");
  strictEqual(cargoTargetDirectory(root, {}), join(root, "target"));
  strictEqual(cargoTargetDirectory(root, { CARGO_TARGET_DIR: "short" }), join(root, "short"));
  const absolute = resolve("custom-target");
  strictEqual(cargoTargetDirectory(root, { CARGO_TARGET_DIR: absolute }), absolute);
});

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("preserves compiler flags while remapping release build paths", () => {
  const env = releaseBuildEnvironment(
    { RUSTFLAGS: "-C opt-level=2", CXXFLAGS: "/W3", _CL_: "/W4" },
    ["C:\\Users\\Example Name", "D:\\project"],
  );
  strictEqual(
    env.CARGO_ENCODED_RUSTFLAGS,
    [
      "-C",
      "opt-level=2",
      "-Clink-arg=/DEBUG:NONE",
      "--remap-path-prefix=C:\\Users\\Example Name=/build",
      "--remap-path-prefix=D:\\project=/build",
    ].join("\x1f"),
  );
  strictEqual(env.CXXFLAGS, "/W3");
  strictEqual(
    env._CL_,
    '/W4 /experimental:deterministic "/pathmap:C:/Users/Example Name=/build" "/pathmap:D:/project=/build" /Z7',
  );
  strictEqual(
    releaseBuildEnvironment({ CARGO_ENCODED_RUSTFLAGS: "-C\x1fopt-level=2" }, [])
      .CARGO_ENCODED_RUSTFLAGS,
    "-C\x1fopt-level=2\x1f-Clink-arg=/DEBUG:NONE",
  );
  throws(
    () => releaseBuildEnvironment({ _CL_: "x".repeat(1024) }, ["C:\\project"]),
    /MSVC _CL_ exceeds/,
  );
});

it("reads the application version from the desktop Cargo manifest", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-version-test-"));
  fixtures.push(root);
  const desktop = join(root, "apps", "desktop", "src-tauri");
  await mkdir(desktop, { recursive: true });
  const manifest = join(desktop, "Cargo.toml");
  await writeFile(manifest, '[package]\nversion = "1.2.3"\n');
  strictEqual(await readAppVersion(root), "1.2.3");
  await writeFile(manifest, '[package]\nversion = "1.2.3-beta.1"\n');
  strictEqual(await readAppVersion(root), "1.2.3-beta.1");
  await writeFile(manifest, '[package]\nversion = "../invalid"\n');
  await rejects(
    readAppVersion(root),
    /desktop Cargo manifest must contain a valid package version/,
  );
  await writeFile(manifest, '[package]\nname = "goldfinch"\n');
  await rejects(
    readAppVersion(root),
    /desktop Cargo manifest must contain a valid package version/,
  );
});

it("requires installed direct dependencies to match their declared versions", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-workspace-test-"));
  fixtures.push(root);
  const backend = join(root, "apps", "backend");
  const contracts = join(root, "packages", "contracts");
  const dependency = join(backend, "node_modules", "fixture");
  await mkdir(dependency, { recursive: true });
  await mkdir(contracts, { recursive: true });
  await writeFile(
    join(backend, "package.json"),
    JSON.stringify({ dependencies: { fixture: "1.2.3" } }),
  );
  await writeFile(join(contracts, "package.json"), JSON.stringify({ dependencies: {} }));
  await writeFile(join(dependency, "index.js"), "export {};");
  const manifest = join(dependency, "package.json");
  await writeFile(
    manifest,
    JSON.stringify({ name: "fixture", version: "1.2.3", main: "index.js" }),
  );
  await validateWorkspace(root);
  await writeFile(
    manifest,
    JSON.stringify({ name: "fixture", version: "1.2.4", main: "index.js" }),
  );
  await rejects(validateWorkspace(root), /frozen-lockfile workspace setup/);
  await rm(dependency, { recursive: true });
  await rejects(validateWorkspace(root), /frozen-lockfile workspace setup/);
});
