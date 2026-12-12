import { parseVersion, versionFromTag } from "./notes";

type Predecessor = { tag: string; version: string; package: string };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function selectPredecessor(pages: unknown, version: string): Predecessor | undefined {
  const target = parseVersion(version);
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error("Invalid GitHub releases response.");
  }
  const candidates: { tag: string; version: string; prerelease: boolean; assets: unknown[] }[] = [];
  for (const page of pages) {
    for (const value of page) {
      if (
        !object(value) ||
        typeof value.tag_name !== "string" ||
        typeof value.draft !== "boolean" ||
        typeof value.prerelease !== "boolean" ||
        !Array.isArray(value.assets)
      ) {
        throw new Error("Invalid GitHub releases response.");
      }
      if (value.draft) continue;
      const previous = versionFromTag(value.tag_name);
      if (!previous || Bun.semver.order(previous, version) >= 0) continue;
      if (!target.prerelease && parseVersion(previous).prerelease) continue;
      candidates.push({
        tag: value.tag_name,
        version: previous,
        prerelease: value.prerelease,
        assets: value.assets,
      });
    }
  }
  candidates.sort((left, right) => Bun.semver.order(right.version, left.version));
  const candidate = candidates[0];
  if (!candidate) return undefined;
  if (candidate.prerelease !== Boolean(parseVersion(candidate.version).prerelease)) {
    throw new Error(`The prerelease flag is inconsistent for ${candidate.tag}.`);
  }
  const name = `Goldfinch-${candidate.version.split("+")[0]}-full.nupkg`;
  const names = candidate.assets.map((asset) => {
    if (!object(asset) || typeof asset.name !== "string") {
      throw new Error(`Invalid assets for ${candidate.tag}.`);
    }
    return asset.name;
  });
  if (!names.includes(name)) throw new Error(`${candidate.tag} is missing the full package.`);
  if (!names.includes("releases.win.json")) {
    throw new Error(`${candidate.tag} is missing its Velopack feed.`);
  }
  return { tag: candidate.tag, version: candidate.version, package: name };
}
