import { afterEach, expect, it } from "bun:test";
import { rejects, strictEqual } from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { archiveTar } from "../archive-tar";
import { removeTestDirectory, testTempRoot } from "../test-temp";
import { inspectReleaseFeed } from "./feed";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeTestDirectory(root);
});

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-feed-test-"));
  fixtures.push(root);
  const directory = join(root, "releases");
  const source = join(root, "source");
  await mkdir(directory);
  await mkdir(source);
  return { directory, source };
}

async function packageAsset(
  fixture: { directory: string; source: string },
  version: string,
  type: "Full" | "Delta",
  runtime = "win-x64",
) {
  await writeFile(
    join(fixture.source, "Goldfinch.nuspec"),
    `<package><metadata><id>Goldfinch</id><version>${version}</version><channel>win</channel><rid>${runtime}</rid><machineArchitecture>x64</machineArchitecture></metadata></package>`,
  );
  const name = `Goldfinch-${version.split("+")[0]}-${type.toLowerCase()}.nupkg`;
  const path = join(fixture.directory, name);
  const child = Bun.spawnSync(
    [archiveTar(), "--format=zip", "-cf", path, "-C", fixture.source, "Goldfinch.nuspec"],
    { windowsHide: true },
  );
  if (child.exitCode !== 0) throw new Error(new TextDecoder().decode(child.stderr));
  const contents = await readFile(path);
  return {
    PackageId: "Goldfinch",
    Version: version,
    Type: type,
    FileName: name,
    SHA256: createHash("sha256").update(contents).digest("hex").toUpperCase(),
    Size: contents.length,
  };
}

async function feed(directory: string, assets: object[]) {
  await writeFile(join(directory, "releases.win.json"), JSON.stringify({ Assets: assets }));
}

it("validates a full predecessor and the generated full and delta feed", async () => {
  const data = await fixture();
  const old = await packageAsset(data, "0.1.0", "Full");
  await feed(data.directory, [old]);
  expect(await inspectReleaseFeed(data.directory, "0.2.0", "before")).toBe("0.1.0");
  const full = await packageAsset(data, "0.2.0", "Full");
  const delta = await packageAsset(data, "0.2.0", "Delta");
  await feed(data.directory, [old, full, delta]);
  await writeFile(join(data.directory, "Goldfinch-win-Portable.zip"), "portable");
  expect(await inspectReleaseFeed(data.directory, "0.2.0", "after", "0.1.0")).toBe("0.1.0");
  await feed(data.directory, [{ ...old, SHA256: "0".repeat(64) }, full, delta]);
  await rejects(
    inspectReleaseFeed(data.directory, "0.2.0", "after", "0.1.0"),
    /Invalid or incompatible/,
  );
});

it("rejects prerelease predecessors in a stable feed and incompatible runtimes", async () => {
  const data = await fixture();
  const preview = await packageAsset(data, "0.2.0-beta.1", "Full");
  await feed(data.directory, [preview]);
  await rejects(inspectReleaseFeed(data.directory, "0.2.0", "before"), /Invalid or incompatible/);
  await rm(join(data.directory, preview.FileName));
  const wrongRuntime = await packageAsset(data, "0.1.0", "Full", "win-arm64");
  await feed(data.directory, [wrongRuntime]);
  await rejects(inspectReleaseFeed(data.directory, "0.2.0-beta.1", "before"), /Incompatible/);
});

it("rejects missing predecessor metadata and missing generated deltas", async () => {
  const data = await fixture();
  const old = await packageAsset(data, "0.1.0", "Full");
  await rejects(inspectReleaseFeed(data.directory, "0.2.0", "before"), { code: "ENOENT" });
  const full = await packageAsset(data, "0.2.0", "Full");
  await feed(data.directory, [old, full]);
  await rejects(inspectReleaseFeed(data.directory, "0.2.0", "after", "0.1.0"), /missing the delta/);
});

it("rejects a feed whose predecessor package is missing", async () => {
  const data = await fixture();
  const old = await packageAsset(data, "0.1.0", "Full");
  await feed(data.directory, [old]);
  await rm(join(data.directory, old.FileName));
  await rejects(inspectReleaseFeed(data.directory, "0.2.0", "before"), /predecessor packages/);
});

it("rejects an older predecessor when the feed lists a newer missing full package", async () => {
  const data = await fixture();
  const old = await packageAsset(data, "0.1.0", "Full");
  const latest = await packageAsset(data, "0.1.1", "Full");
  await feed(data.directory, [old, latest]);
  await rm(join(data.directory, latest.FileName));
  await rejects(inspectReleaseFeed(data.directory, "0.2.0", "before"), /latest compatible/);
});

it("accepts Velopack filenames that omit SemVer build metadata", async () => {
  const data = await fixture();
  const full = await packageAsset(data, "0.2.0+build.1", "Full");
  await feed(data.directory, [full]);
  await writeFile(join(data.directory, "Goldfinch-win-Portable.zip"), "portable");
  expect(await inspectReleaseFeed(data.directory, "0.2.0+build.1", "after")).toBeUndefined();
});

const windowsTest = process.platform === "win32" ? it : it.skip;
windowsTest("inspects packages when GNU tar is first on PATH", async () => {
  const git = Bun.spawnSync(["git", "--exec-path"], { windowsHide: true });
  if (git.exitCode !== 0) throw new Error(new TextDecoder().decode(git.stderr));
  const bin = resolve(new TextDecoder().decode(git.stdout).trim(), "..", "..", "..", "usr", "bin");
  const gnuTar = join(bin, "tar.exe");
  if (!(await Bun.file(gnuTar).exists())) throw new Error("Git for Windows GNU tar is required.");
  const data = await fixture();
  const full = await packageAsset(data, "0.1.0", "Full");
  await feed(data.directory, [full]);
  const script = `
import { inspectReleaseFeed } from ${JSON.stringify(join(import.meta.dir, "feed.ts"))};
import { inspectArchive } from ${JSON.stringify(join(import.meta.dir, "..", "release", "archive.ts"))};
if (Bun.which("tar")?.toLowerCase() !== ${JSON.stringify(gnuTar.toLowerCase())}) throw new Error("GNU tar is not first on PATH");
if (await inspectReleaseFeed(${JSON.stringify(data.directory)}, "0.2.0", "before") !== "0.1.0") throw new Error("Unexpected predecessor");
await inspectArchive(${JSON.stringify(join(data.directory, full.FileName))}, ${JSON.stringify(["Z:\\build-root"])});
`;
  const child = Bun.spawnSync([process.execPath, "-e", script], {
    env: { ...process.env, PATH: `${bin};${process.env.PATH ?? ""}` },
    stderr: "pipe",
    windowsHide: true,
  });
  strictEqual(child.exitCode, 0, new TextDecoder().decode(child.stderr));
});
