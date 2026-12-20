import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readAppVersion } from "../portable/workspace";
import { testTempRoot } from "../test-temp";
import { releaseMetadata } from "./metadata";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("validates the tag and selects the matching release notes", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-release-metadata-"));
  fixtures.push(root);
  const desktop = join(root, "apps", "desktop", "src-tauri");
  await mkdir(desktop, { recursive: true });
  const manifest = join(desktop, "Cargo.toml");
  await writeFile(manifest, '[package]\nversion = "0.2.0-beta.1"\n');
  await writeFile(
    join(root, "CHANGELOG.md"),
    "## Unreleased\n\n- Upcoming.\n\n## 0.1.0\n\n- Old.\n",
  );
  expect(await releaseMetadata(root, "v0.2.0-beta.1")).toEqual({
    version: "0.2.0-beta.1",
    prerelease: true,
    notes: "- Upcoming.",
  });
  await rejects(releaseMetadata(root, "v0.1.0"), /does not match/);
  await writeFile(manifest, '[package]\nversion = "0.1.0"\n');
  expect(await releaseMetadata(root, "v0.1.0")).toEqual({
    version: "0.1.0",
    prerelease: false,
    notes: "- Old.",
  });
});

it("reports metadata for the checked-out release through the command entry point", async () => {
  const root = resolve(import.meta.dir, "..", "..");
  const version = await readAppVersion(root);
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-install",
      join(root, "tools", "release", "metadata-main.ts"),
      `v${version}`,
    ],
    { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [output, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ status, error }).toEqual({ status: 0, error: "" });
  expect(JSON.parse(output)).toEqual(await releaseMetadata(root, `v${version}`));
});
