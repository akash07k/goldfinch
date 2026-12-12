import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-temp";
import { assetDetails, validateDraft } from "./draft";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

const expected = [
  { name: "releases.win.json", size: 12, digest: `sha256:${"a".repeat(64)}` },
  { name: "Goldfinch-0.2.0-full.nupkg", size: 100, digest: `sha256:${"b".repeat(64)}` },
];

function draft() {
  return {
    tag_name: "v0.2.0",
    draft: true,
    prerelease: false,
    assets: [
      ...expected.map((asset) => ({ ...asset, state: "uploaded" })),
      { name: "operator-notes.txt", state: "uploaded", size: 4, digest: null },
    ],
  };
}

it("accepts an intact draft while preserving unrelated assets", () => {
  expect(() => validateDraft(draft(), "v0.2.0", false, expected, expected)).not.toThrow();
});

it("computes details from asset bytes and rejects missing files", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-release-draft-"));
  fixtures.push(root);
  const path = join(root, "asset.txt");
  await writeFile(path, "abc");
  expect(await assetDetails([path])).toEqual([
    {
      name: "asset.txt",
      size: 3,
      digest: "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    },
  ]);
  await rejects(assetDetails([join(root, "missing")]));
});

it("rejects published, mismatched, missing, or incomplete release assets", () => {
  expect(() =>
    validateDraft({ ...draft(), draft: false }, "v0.2.0", false, expected, expected),
  ).toThrow("published");
  expect(() =>
    validateDraft({ ...draft(), prerelease: true }, "v0.2.0", false, expected, expected),
  ).toThrow("prerelease");
  expect(() =>
    validateDraft({ ...draft(), tag_name: "v0.1.0" }, "v0.2.0", false, expected, expected),
  ).toThrow("tag");
  expect(() =>
    validateDraft(
      { ...draft(), assets: draft().assets.slice(1) },
      "v0.2.0",
      false,
      expected,
      expected,
    ),
  ).toThrow("releases.win.json");
  expect(() =>
    validateDraft(
      { ...draft(), assets: draft().assets.map((asset) => ({ ...asset, digest: "sha256:wrong" })) },
      "v0.2.0",
      false,
      expected,
      expected,
    ),
  ).toThrow("releases.win.json");
  expect(() =>
    validateDraft(
      { ...draft(), assets: draft().assets.map((asset) => ({ ...asset, state: "starter" })) },
      "v0.2.0",
      false,
      expected,
      expected,
    ),
  ).toThrow("releases.win.json");
  expect(() => validateDraft(draft(), "v0.2.0", false, expected, expected.slice(1))).toThrow(
    "Downloaded release asset",
  );
  expect(() =>
    validateDraft(
      { ...draft(), assets: draft().assets.map((asset) => ({ ...asset, digest: null })) },
      "v0.2.0",
      false,
      expected,
      expected,
    ),
  ).not.toThrow();
});
