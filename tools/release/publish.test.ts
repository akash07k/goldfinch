import { afterEach, beforeEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isolateTestTemp, testTempRoot } from "../test-temp";
import { releaseAssetPaths } from "./assets";
import { assetDetails } from "./draft";
import { publishRelease, type ReleaseHost } from "./publish";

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

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-publish-test-"));
  fixtures.push(root);
  const files = [join(root, "first.zip"), join(root, "second.zip")];
  await Promise.all(files.map((file) => writeFile(file, `contents of ${basename(file)}`)));
  const assets = new Map<string, string>([["operator.txt", "unrelated"]]);
  let release: { id: number; tag_name: string; draft: boolean; prerelease: boolean } | undefined;
  let failUpload = "";
  let published = 0;
  async function draft() {
    if (!release) return undefined;
    const generated = await assetDetails(
      [...assets.entries()].filter(([name]) => name !== "operator.txt").map(([, path]) => path),
    );
    return {
      ...release,
      assets: [
        ...generated.map((asset) => ({ ...asset, state: "uploaded" })),
        { name: "operator.txt", size: 9, state: "uploaded", digest: null },
      ],
    };
  }
  const host: ReleaseHost = {
    async find() {
      return draft();
    },
    async create(tag, prerelease, notesFile) {
      expect(dirname(dirname(notesFile))).toBe(testTempRoot());
      release = { id: 1, tag_name: tag, draft: true, prerelease };
      return draft();
    },
    async read(id) {
      return release?.id === id ? draft() : undefined;
    },
    async upload(_tag, path) {
      if (basename(path) === failUpload) throw new Error("upload failed");
      assets.set(basename(path), path);
    },
    async download(_tag, name, directory) {
      const path = assets.get(name);
      if (!path) throw new Error(`Missing ${name}`);
      await copyFile(path, join(directory, name));
    },
    async publish() {
      if (!release) throw new Error("No draft");
      release.draft = false;
      published++;
    },
  };
  return {
    files,
    host,
    assets,
    fail: (value: string) => {
      failUpload = value;
    },
    published: () => published,
  };
}

it("reuses a failed draft, retains unrelated assets, and publishes only after validation", async () => {
  const data = await fixture();
  const metadata = { tag: "v0.2.0", prerelease: false, notes: "Release notes" };
  data.fail("second.zip");
  await rejects(publishRelease(data.host, metadata, data.files), /upload failed/);
  expect(data.published()).toBe(0);
  expect(data.assets.has("first.zip")).toBe(true);
  expect(data.assets.get("operator.txt")).toBe("unrelated");
  data.fail("");
  await publishRelease(data.host, metadata, data.files);
  expect(data.published()).toBe(1);
  expect(data.assets.get("operator.txt")).toBe("unrelated");
  await rejects(publishRelease(data.host, metadata, data.files), /already published/);
  expect(data.published()).toBe(1);
});

it("publishes a newly created draft even when the release list has not refreshed", async () => {
  const data = await fixture();
  const find = data.host.find.bind(data.host);
  let reads = 0;
  data.host.find = async (tag) => {
    reads++;
    return reads === 1 ? find(tag) : undefined;
  };
  await publishRelease(
    data.host,
    { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
    data.files,
  );
  expect(data.published()).toBe(1);
});

it("publishes the new release without uploading the predecessor used for validation", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const windows = join(root, "windows");
  const linux = join(root, "linux");
  await Promise.all([mkdir(windows), mkdir(linux)]);
  const paths = releaseAssetPaths(windows, linux, "0.2.0", "0.1.0");
  await Promise.all(paths.map((path) => writeFile(path, `contents of ${basename(path)}`)));
  await writeFile(join(windows, "Goldfinch-0.1.0-full.nupkg"), "predecessor");

  await publishRelease(
    data.host,
    { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
    paths,
  );

  expect(data.published()).toBe(1);
  expect(data.assets.has("Goldfinch-0.2.0-full.nupkg")).toBe(true);
  expect(data.assets.has("Goldfinch-0.2.0-delta.nupkg")).toBe(true);
  expect(data.assets.has("Goldfinch-0.1.0-full.nupkg")).toBe(false);
});

it("rejects a draft without an ID before uploading assets", async () => {
  const data = await fixture();
  data.host.create = async (tag, prerelease) => ({ tag_name: tag, draft: true, prerelease });
  await rejects(
    publishRelease(data.host, { tag: "v0.2.0", prerelease: false, notes: "" }, data.files),
    /Invalid GitHub release ID/,
  );
  expect(data.assets.has("first.zip")).toBe(false);
  expect(data.published()).toBe(0);
});

it("stops uploading when a draft is observed to have been published", async () => {
  const data = await fixture();
  const read = data.host.read.bind(data.host);
  data.host.read = async (id) => {
    const result = await read(id);
    return result && typeof result === "object" ? { ...result, draft: false } : result;
  };
  await rejects(
    publishRelease(data.host, { tag: "v0.2.0", prerelease: false, notes: "" }, data.files),
    /already published/,
  );
  expect(data.assets.has("first.zip")).toBe(false);
  expect(data.published()).toBe(0);
});

it("does not publish when downloaded assets differ", async () => {
  const data = await fixture();
  const download = data.host.download.bind(data.host);
  data.host.download = async (tag, name, directory) => {
    await download(tag, name, directory);
    await writeFile(join(directory, name), "wrong");
  };
  await rejects(
    publishRelease(data.host, { tag: "v0.2.0", prerelease: false, notes: "" }, data.files),
    /Downloaded release asset/,
  );
  expect(data.published()).toBe(0);
});
