import { afterEach, beforeEach, expect, it } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { archiveTar } from "../archive-tar";
import { inspectArchive } from "../release/archive";
import { isolateTestTemp, testTempRoot } from "../test-temp";
import { inspectReleaseFeed, velopackPackArguments } from "./feed";

const fixtures: string[] = [];
let restoreTemp: () => void;

beforeEach(() => {
  restoreTemp = isolateTestTemp();
});
afterEach(async () => {
  try {
    for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
  } finally {
    restoreTemp();
  }
});

it("packages isolated stable and prerelease feeds with usable deltas", async () => {
  if (process.platform !== "win32") throw new Error("This Velopack test requires Windows.");
  const vpk = Bun.which("vpk");
  if (!vpk) throw new Error("Velopack CLI 1.2.161 is required on PATH.");
  const vpkPath = vpk;
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error("SystemRoot is required to locate the test executable.");
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-velopack-test-"));
  fixtures.push(root);
  const payload = join(root, "payload");
  const stable = join(root, "stable");
  const preview = join(root, "preview");
  const next = join(root, "next");
  await mkdir(payload);
  await mkdir(stable);
  await mkdir(preview);
  await mkdir(next);
  const executable = join(systemRoot, "System32", "notepad.exe");
  await copyFile(executable, join(payload, "Goldfinch.exe"));

  async function run(...args: string[]) {
    const child = Bun.spawn([vpkPath, "--skip-updates", ...args], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (status !== 0) throw new Error(`vpk failed (${status}): ${stdout}\n${stderr}`);
  }

  async function pack(directory: string, version: string) {
    const notes = join(root, "notes.md");
    await writeFile(join(payload, "release.txt"), version);
    await writeFile(notes, `- Notes for ${version}`);
    await run(...velopackPackArguments(version, payload, directory, notes));
    const feed: unknown = JSON.parse(await readFile(join(directory, "releases.win.json"), "utf8"));
    expect(feed).toMatchObject({
      Assets: expect.arrayContaining([
        expect.objectContaining({
          Version: version,
          Type: "Full",
          NotesMarkdown: `- Notes for ${version}`,
        }),
      ]),
    });
  }

  expect(await inspectReleaseFeed(stable, "0.1.0", "before")).toBeUndefined();
  await pack(stable, "0.1.0");
  await inspectReleaseFeed(stable, "0.1.0", "after");
  await copyFile(
    join(stable, "Goldfinch-0.1.0-full.nupkg"),
    join(preview, "Goldfinch-0.1.0-full.nupkg"),
  );
  await copyFile(join(stable, "releases.win.json"), join(preview, "releases.win.json"));
  expect(await inspectReleaseFeed(preview, "0.2.0-beta.1", "before")).toBe("0.1.0");
  await pack(preview, "0.2.0-beta.1");
  await inspectReleaseFeed(preview, "0.2.0-beta.1", "after", "0.1.0");
  expect(await inspectReleaseFeed(stable, "0.2.0", "before")).toBe("0.1.0");
  await pack(stable, "0.2.0");
  await inspectReleaseFeed(stable, "0.2.0", "after", "0.1.0");
  await copyFile(
    join(stable, "Goldfinch-0.2.0-full.nupkg"),
    join(next, "Goldfinch-0.2.0-full.nupkg"),
  );
  await copyFile(join(stable, "releases.win.json"), join(next, "releases.win.json"));
  expect(await inspectReleaseFeed(next, "0.3.0", "before")).toBe("0.2.0");
  await pack(next, "0.3.0");
  await inspectReleaseFeed(next, "0.3.0", "after", "0.2.0");

  const deltaCases: [string, string][] = [
    [stable, "0.2.0"],
    [preview, "0.2.0-beta.1"],
  ];
  for (const [directory, version] of deltaCases) {
    const patched = join(root, `patched-${version}.nupkg`);
    await run(
      "delta",
      "patch",
      "--base",
      join(directory, "Goldfinch-0.1.0-full.nupkg"),
      "--patch",
      join(directory, `Goldfinch-${version}-delta.nupkg`),
      "--output",
      patched,
    );
    const command = Bun.spawnSync([archiveTar(), "-xOf", patched, "lib/app/Goldfinch.exe"], {
      windowsHide: true,
    });
    if (command.exitCode !== 0) throw new Error(new TextDecoder().decode(command.stderr));
    expect(new Uint8Array(command.stdout)).toEqual(await Bun.file(executable).bytes());
    await inspectArchive(join(directory, `Goldfinch-${version}-delta.nupkg`), ["Z:\\build-root"], {
      base: join(directory, "Goldfinch-0.1.0-full.nupkg"),
      full: join(directory, `Goldfinch-${version}-full.nupkg`),
    });
  }
  const skipped = join(root, "patched-skipped.nupkg");
  await run(
    "delta",
    "patch",
    "--base",
    join(root, "patched-0.2.0.nupkg"),
    "--patch",
    join(next, "Goldfinch-0.3.0-delta.nupkg"),
    "--output",
    skipped,
  );
  const changed = Bun.spawnSync([archiveTar(), "-xOf", skipped, "lib/app/release.txt"], {
    windowsHide: true,
  });
  if (changed.exitCode !== 0) throw new Error(new TextDecoder().decode(changed.stderr));
  expect(new TextDecoder().decode(changed.stdout)).toBe("0.3.0");
  await inspectArchive(join(next, "Goldfinch-0.3.0-delta.nupkg"), ["Z:\\build-root"], {
    base: join(next, "Goldfinch-0.2.0-full.nupkg"),
    full: join(next, "Goldfinch-0.3.0-full.nupkg"),
  });
}, 60_000);
