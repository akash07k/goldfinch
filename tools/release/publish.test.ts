import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { assetDetails } from "./draft";
import { publishRelease, type ReleaseHost } from "./publish";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-publish-test-"));
  fixtures.push(root);
  const files = [join(root, "first.zip"), join(root, "second.zip")];
  await Promise.all(files.map((file) => writeFile(file, `contents of ${basename(file)}`)));
  const assets = new Map<string, string>([["operator.txt", "unrelated"]]);
  let release: { tag_name: string; draft: boolean; prerelease: boolean } | undefined;
  let failUpload = "";
  let published = 0;
  const host: ReleaseHost = {
    async find() {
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
    },
    async create(tag, prerelease) {
      release = { tag_name: tag, draft: true, prerelease };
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

it("stops uploading when a draft is observed to have been published", async () => {
  const data = await fixture();
  const find = data.host.find.bind(data.host);
  let reads = 0;
  data.host.find = async (tag) => {
    const result = await find(tag);
    reads++;
    return reads === 3 && result && typeof result === "object"
      ? { ...result, draft: false }
      : result;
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
