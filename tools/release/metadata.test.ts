import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";
import { releaseMetadata } from "./metadata";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeTestDirectory(root);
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

it("reports and validates release metadata through the command entry point", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-release-metadata-cli-"));
  fixtures.push(root);
  const source = resolve(import.meta.dir, "..", "..");
  for (const path of [
    join("tools", "release", "metadata-main.ts"),
    join("tools", "release", "metadata.ts"),
    join("tools", "release", "notes.ts"),
    join("tools", "portable", "workspace.ts"),
    join("packages", "contracts", "src", "release", "versions.ts"),
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await copyFile(join(source, path), join(root, path));
  }
  const desktop = join(root, "apps", "desktop", "src-tauri");
  await mkdir(desktop, { recursive: true });
  await writeFile(join(desktop, "Cargo.toml"), '[package]\nversion = "0.1.0"\n');
  const changelog = join(root, "CHANGELOG.md");
  await writeFile(changelog, "## Unreleased\n\n- Upcoming.\n");

  async function run(tag: string) {
    const child = Bun.spawn(
      [process.execPath, "--no-install", join(root, "tools", "release", "metadata-main.ts"), tag],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const [output, error, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { output, error, status };
  }

  const unreleased = await run("v0.1.0");
  expect(unreleased.status).not.toBe(0);
  expect(unreleased.error).toContain("The changelog is missing its 0.1.0 section.");
  await writeFile(changelog, "## Unreleased\n\n- Upcoming.\n\n## 0.1.0\n\n- Released.\n");
  const released = await run("v0.1.0");
  expect({ status: released.status, error: released.error }).toEqual({ status: 0, error: "" });
  expect(JSON.parse(released.output)).toEqual({
    version: "0.1.0",
    prerelease: false,
    notes: "- Released.",
  });
  const mismatch = await run("v0.2.0");
  expect(mismatch.status).not.toBe(0);
  expect(mismatch.error).toContain("does not match manifest version");
});
