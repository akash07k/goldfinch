import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-temp";
import { publishStandalone } from "./stage";

const fixtures: string[] = [];
const executable = process.platform === "win32" ? "goldfinch-backend.exe" : "goldfinch-backend";

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-stage-"));
  fixtures.push(root);
  return root;
}

async function stage(root: string, version: string) {
  const source = join(root, `stage-${version}`);
  for (const name of ["web", "pi", "sounds", "photon"]) {
    await mkdir(join(source, name), { recursive: true });
    await writeFile(join(source, name, "generated"), `${name}-${version}`);
  }
  await writeFile(join(source, executable), `executable-${version}`);
  await writeFile(join(source, "LICENSE"), `license-${version}`);
  await writeFile(join(source, "CREDITS.md"), `credits-${version}`);
  return source;
}

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("preserves user files outside reserved paths and replaces colliding generated files", async () => {
  const root = await fixture();
  const output = join(root, "output");
  await mkdir(join(output, "data"), { recursive: true });
  await writeFile(join(output, "data", "draft"), "keep draft");
  await writeFile(join(output, "config.toml"), "keep config");
  await writeFile(join(output, "notes.txt"), "keep notes");
  await publishStandalone(await stage(root, "one"), output, executable);
  await writeFile(join(output, "web", "new-asset"), "user file in reserved path");
  const next = await stage(root, "two");
  await writeFile(join(next, "web", "new-asset"), "new generated asset");
  await publishStandalone(next, output, executable);
  expect(await readFile(join(output, executable), "utf8")).toBe("executable-two");
  expect(await readFile(join(output, "CREDITS.md"), "utf8")).toBe("credits-two");
  expect(await readFile(join(output, "web", "generated"), "utf8")).toBe("web-two");
  expect(await readFile(join(output, "data", "draft"), "utf8")).toBe("keep draft");
  expect(await readFile(join(output, "config.toml"), "utf8")).toBe("keep config");
  expect(await readFile(join(output, "notes.txt"), "utf8")).toBe("keep notes");
  expect(await readFile(join(output, "web", "new-asset"), "utf8")).toBe("new generated asset");
});

it("does not replace a non-file executable or change resources when replacement fails", async () => {
  const root = await fixture();
  const output = join(root, "output");
  await mkdir(join(output, executable), { recursive: true });
  await mkdir(join(output, "web"));
  await writeFile(join(output, "web", "generated"), "old web");
  await writeFile(join(output, "config.toml"), "keep config");
  await rejects(publishStandalone(await stage(root, "one"), output, executable), /executable/i);
  expect(await readFile(join(output, "web", "generated"), "utf8")).toBe("old web");
  expect(await readFile(join(output, "config.toml"), "utf8")).toBe("keep config");
});

it("refuses to overwrite a conflicting first-build file without an existing backend", async () => {
  const root = await fixture();
  const output = join(root, "output");
  await mkdir(output);
  await writeFile(join(output, "LICENSE"), "unrelated license");
  await rejects(publishStandalone(await stage(root, "one"), output, executable), /LICENSE/);
  expect(await readFile(join(output, "LICENSE"), "utf8")).toBe("unrelated license");
  expect(await Bun.file(join(output, executable)).exists()).toBe(false);
});

it("reports an incomplete package if generated resource replacement fails", async () => {
  const root = await fixture();
  const output = join(root, "output");
  await mkdir(join(output, "data"), { recursive: true });
  await writeFile(join(output, executable), "old executable");
  await writeFile(join(output, "web"), "keep conflicting file");
  await writeFile(join(output, "data", "draft"), "keep draft");
  await writeFile(join(output, "config.toml"), "keep config");
  await rejects(publishStandalone(await stage(root, "one"), output, executable), /incomplete/i);
  expect(await readFile(join(output, "web"), "utf8")).toBe("keep conflicting file");
  expect(await readFile(join(output, "data", "draft"), "utf8")).toBe("keep draft");
  expect(await readFile(join(output, "config.toml"), "utf8")).toBe("keep config");
});
