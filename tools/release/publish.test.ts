import { afterEach, beforeEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  const assets = new Map<string, string>();
  const assetIds = new Map<string, number>();
  let nextAssetId = 1;
  let release:
    | { id: number; tag_name: string; draft: boolean; prerelease: boolean; body: string }
    | undefined;
  let failUpload = "";
  let published = 0;
  async function draft() {
    if (!release) return undefined;
    const generated = await assetDetails([...assets.values()]);
    return {
      ...release,
      assets: generated.map((asset) => {
        if (!assetIds.has(asset.name)) assetIds.set(asset.name, nextAssetId++);
        return { ...asset, id: assetIds.get(asset.name), state: "uploaded" };
      }),
    };
  }
  const host: ReleaseHost = {
    async find() {
      return draft();
    },
    async create(tag, prerelease, notesFile) {
      expect(dirname(dirname(notesFile))).toBe(testTempRoot());
      release = {
        id: 1,
        tag_name: tag,
        draft: true,
        prerelease,
        body: await readFile(notesFile, "utf8"),
      };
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
    async deleteAsset(id) {
      const name = [...assetIds.entries()].find((entry) => entry[1] === id)?.[0];
      if (!name) throw new Error(`Missing asset ${id}`);
      assets.delete(name);
      assetIds.delete(name);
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

it("reuses a failed draft and publishes only after validation", async () => {
  const data = await fixture();
  const metadata = { tag: "v0.2.0", prerelease: false, notes: "Release notes" };
  data.fail("second.zip");
  await rejects(publishRelease(data.host, metadata, data.files), /upload failed/);
  expect(data.published()).toBe(0);
  expect(data.assets.has("first.zip")).toBe(true);
  data.fail("");
  const uploaded: string[] = [];
  const upload = data.host.upload.bind(data.host);
  data.host.upload = async (tag, path) => {
    uploaded.push(basename(path));
    await upload(tag, path);
  };
  await publishRelease(data.host, metadata, data.files);
  expect(uploaded).toEqual(["second.zip"]);
  expect(data.published()).toBe(1);
  await rejects(publishRelease(data.host, metadata, data.files), /already published/);
  expect(data.published()).toBe(1);
});

it("preserves an existing asset with the right name but different contents", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  const different = join(root, "alternate", "first.zip");
  await mkdir(dirname(different));
  await writeFile(notes, "Release notes");
  await writeFile(different, "operator content");
  await data.host.create("v0.2.0", false, notes);
  data.assets.set("first.zip", different);
  await rejects(
    publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
    ),
    /Existing draft release asset does not match/,
  );
  expect(data.assets.get("first.zip")).toBe(different);
  expect(data.assets.has("second.zip")).toBe(false);
  expect(data.published()).toBe(0);
});

it.each([false, true])(
  "replaces a conflicting draft asset only after confirmation: %s",
  async (confirmed) => {
    const data = await fixture();
    const root = dirname(data.files[0]!);
    const notes = join(root, "notes.md");
    const different = join(root, "alternate", "first.zip");
    await mkdir(dirname(different));
    await writeFile(notes, "Release notes");
    await writeFile(different, "old package");
    await data.host.create("v0.2.0", false, notes);
    data.assets.set("first.zip", different);
    const publish = publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
      async (conflicts) => {
        expect(conflicts).toEqual(["first.zip"]);
        return confirmed;
      },
    );
    if (confirmed) {
      await publish;
      expect(data.assets.get("first.zip")).toBe(data.files[0]);
      expect(data.published()).toBe(1);
    } else {
      await rejects(publish, /No assets were replaced/);
      expect(data.assets.get("first.zip")).toBe(different);
      expect(data.published()).toBe(0);
    }
  },
);

it("does not replace an asset changed during confirmation", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  const different = join(root, "alternate", "first.zip");
  await mkdir(dirname(different));
  await writeFile(notes, "Release notes");
  await writeFile(different, "old package");
  await data.host.create("v0.2.0", false, notes);
  data.assets.set("first.zip", different);
  await rejects(
    publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
      async () => {
        await writeFile(different, "new package");
        return true;
      },
    ),
    /draft release changed/,
  );
  expect(data.assets.get("first.zip")).toBe(different);
  expect(data.assets.has("second.zip")).toBe(false);
  expect(data.published()).toBe(0);
});

it("preserves remaining conflicting assets when a replacement upload fails", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  await writeFile(notes, "Release notes");
  await data.host.create("v0.2.0", false, notes);
  for (const file of data.files) {
    const old = join(root, "alternate", basename(file));
    await mkdir(dirname(old), { recursive: true });
    await writeFile(old, `old ${basename(file)}`);
    data.assets.set(basename(file), old);
  }
  data.fail("first.zip");
  await rejects(
    publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
      async () => true,
    ),
    /upload failed/,
  );
  expect(data.assets.has("first.zip")).toBe(false);
  expect(data.assets.get("second.zip")).toBe(join(root, "alternate", "second.zip"));
  expect(data.published()).toBe(0);
});

it("replaces multiple conflicting assets one at a time", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  await writeFile(notes, "Release notes");
  await data.host.create("v0.2.0", false, notes);
  for (const file of data.files) {
    const old = join(root, "alternate", basename(file));
    await mkdir(dirname(old), { recursive: true });
    await writeFile(old, `old ${basename(file)}`);
    data.assets.set(basename(file), old);
  }
  await publishRelease(
    data.host,
    { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
    data.files,
    async () => true,
  );
  expect(data.assets.get("first.zip")).toBe(data.files[0]);
  expect(data.assets.get("second.zip")).toBe(data.files[1]);
  expect(data.published()).toBe(1);
});

it("does not delete an asset when identity verification fails after confirmation", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  const old = join(root, "alternate", "first.zip");
  await mkdir(dirname(old));
  await writeFile(notes, "Release notes");
  await writeFile(old, "old package");
  await data.host.create("v0.2.0", false, notes);
  data.assets.set("first.zip", old);
  await rejects(
    publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
      async () => true,
      async () => {
        throw new Error("tag changed");
      },
    ),
    /tag changed/,
  );
  expect(data.assets.get("first.zip")).toBe(old);
  expect(data.published()).toBe(0);
});

it("rechecks release identity after replacement confirmation and before publication", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  const old = join(root, "alternate", "first.zip");
  await mkdir(dirname(old));
  await writeFile(notes, "Release notes");
  await writeFile(old, "old package");
  await data.host.create("v0.2.0", false, notes);
  data.assets.set("first.zip", old);
  let checks = 0;
  await publishRelease(
    data.host,
    { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
    data.files,
    async () => true,
    async () => {
      checks++;
      if (checks === 1) expect(data.assets.get("first.zip")).toBe(old);
      if (checks === 2) expect(data.published()).toBe(0);
    },
  );
  expect(checks).toBe(2);
  expect(data.published()).toBe(1);
});

it("offers to replace an incomplete upload without downloading it", async () => {
  const data = await fixture();
  const root = dirname(data.files[0]!);
  const notes = join(root, "notes.md");
  const different = join(root, "alternate", "first.zip");
  await mkdir(dirname(different));
  await writeFile(notes, "Release notes");
  await writeFile(different, "old package");
  await data.host.create("v0.2.0", false, notes);
  data.assets.set("first.zip", different);
  const find = data.host.find.bind(data.host);
  const read = data.host.read.bind(data.host);
  const starter = async (result: unknown) => {
    if (
      result &&
      typeof result === "object" &&
      "assets" in result &&
      Array.isArray(result.assets) &&
      data.assets.get("first.zip") === different
    ) {
      return {
        ...result,
        assets: result.assets.map((asset) =>
          asset.name === "first.zip"
            ? { ...asset, state: "starter", size: 0, digest: null }
            : asset,
        ),
      };
    }
    return result;
  };
  data.host.find = async (tag) => starter(await find(tag));
  data.host.read = async (id) => starter(await read(id));
  const download = data.host.download.bind(data.host);
  data.host.download = async (tag, name, directory) => {
    if (name === "first.zip" && data.assets.get(name) === different) {
      throw new Error("An incomplete upload cannot be downloaded.");
    }
    await download(tag, name, directory);
  };
  await publishRelease(
    data.host,
    { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
    data.files,
    async (conflicts) => {
      expect(conflicts).toEqual(["first.zip"]);
      return true;
    },
  );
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

it.each([
  { body: "Changed notes", assets: [], error: /notes do not match/ },
  {
    body: "Release notes",
    assets: [{ name: "operator.txt" }],
    error: /Unexpected draft release asset/,
  },
])("leaves an incompatible draft untouched", async ({ body, assets, error }) => {
  const data = await fixture();
  data.host.find = async () => ({
    id: 1,
    tag_name: "v0.2.0",
    draft: true,
    prerelease: false,
    body,
    assets,
  });
  await rejects(
    publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
    ),
    error,
  );
  expect(data.assets.size).toBe(0);
  expect(data.published()).toBe(0);
});

it("does not publish if the notes change after upload", async () => {
  const data = await fixture();
  const read = data.host.read.bind(data.host);
  let reads = 0;
  data.host.read = async (id) => {
    const result = await read(id);
    reads++;
    return reads === 3 && result && typeof result === "object"
      ? { ...result, body: "Changed notes" }
      : result;
  };
  await rejects(
    publishRelease(
      data.host,
      { tag: "v0.2.0", prerelease: false, notes: "Release notes" },
      data.files,
    ),
    /notes do not match/,
  );
  expect(data.assets.size).toBe(2);
  expect(data.published()).toBe(0);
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
  data.host.create = async (tag, prerelease) => ({
    tag_name: tag,
    draft: true,
    prerelease,
    body: "",
    assets: [],
  });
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
