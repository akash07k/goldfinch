import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { sha256 } from "../portable/feed";

export type ExpectedAsset = { name: string; size: number; digest: string };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireDraft(release: unknown, tag: string, prerelease: boolean) {
  if (!object(release) || typeof release.draft !== "boolean") {
    throw new Error("Invalid GitHub release response.");
  }
  if (!release.draft) throw new Error("The release is already published.");
  if (release.tag_name !== tag) throw new Error("The draft release tag does not match.");
  if (release.prerelease !== prerelease) {
    throw new Error("The draft release prerelease flag does not match.");
  }
  return release;
}

export function validateDraft(
  value: unknown,
  tag: string,
  prerelease: boolean,
  expected: ExpectedAsset[],
  downloaded: ExpectedAsset[],
) {
  const release = requireDraft(value, tag, prerelease);
  if (!Array.isArray(release.assets) || expected.length === 0) {
    throw new Error("The draft release asset list is invalid.");
  }
  if (new Set(expected.map((asset) => asset.name)).size !== expected.length) {
    throw new Error("Expected release asset names are not unique.");
  }
  for (const asset of expected) {
    const matches = release.assets.filter(
      (entry: unknown) => object(entry) && entry.name === asset.name,
    );
    if (
      matches.length !== 1 ||
      !object(matches[0]) ||
      matches[0].state !== "uploaded" ||
      matches[0].size !== asset.size ||
      (matches[0].digest !== null && matches[0].digest !== asset.digest)
    ) {
      throw new Error(`Missing or incorrect uploaded release asset: ${asset.name}`);
    }
    const copies = downloaded.filter((entry) => entry.name === asset.name);
    if (
      copies.length !== 1 ||
      copies[0]?.size !== asset.size ||
      copies[0]?.digest !== asset.digest
    ) {
      throw new Error(`Downloaded release asset does not match: ${asset.name}`);
    }
  }
}

export async function assetDetails(paths: string[]): Promise<ExpectedAsset[]> {
  return Promise.all(
    paths.map(async (path) => {
      const file = await stat(path);
      if (!file.isFile() || !file.size) throw new Error(`Invalid release asset: ${basename(path)}`);
      return { name: basename(path), size: file.size, digest: `sha256:${await sha256(path)}` };
    }),
  );
}
