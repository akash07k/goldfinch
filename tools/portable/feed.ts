import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { archiveTar } from "../archive-tar";
import { parseVersion } from "../release/notes";

type Asset = {
  PackageId: string;
  Version: string;
  Type: "Full" | "Delta";
  FileName: string;
  SHA256: string;
  Size: number;
};

export function velopackPackArguments(
  version: string,
  payload: string,
  output: string,
  notes: string,
) {
  return [
    "pack",
    "--packId",
    "Goldfinch",
    "--packVersion",
    version,
    "--packDir",
    payload,
    "--mainExe",
    "Goldfinch.exe",
    "--runtime",
    "win-x64",
    "--outputDir",
    output,
    "--releaseNotes",
    notes,
    "--noInst",
  ];
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageName(version: string, type: "Full" | "Delta") {
  return `Goldfinch-${version.split("+")[0]}-${type.toLowerCase()}.nupkg`;
}

async function metadata(path: string) {
  const child = Bun.spawn([archiveTar(), "-xOf", path, "Goldfinch.nuspec"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [text, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0) throw new Error(`Cannot inspect ${path}: ${error.trim()}`);
  const parsed: unknown = Bun.XML.parse(text);
  if (!object(parsed) || !object(parsed.package) || !object(parsed.package.metadata)) {
    throw new Error(`Invalid package metadata in ${path}.`);
  }
  const result = parsed.package.metadata;
  if (
    result.id !== "Goldfinch" ||
    result.channel !== "win" ||
    result.rid !== "win-x64" ||
    result.machineArchitecture !== "x64" ||
    typeof result.version !== "string"
  ) {
    throw new Error(`Incompatible Velopack package: ${path}.`);
  }
  parseVersion(result.version);
  return result.version;
}

export async function sha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function readAssets(directory: string): Promise<Asset[]> {
  const parsed: unknown = JSON.parse(await readFile(join(directory, "releases.win.json"), "utf8"));
  if (!object(parsed) || !Array.isArray(parsed.Assets)) {
    throw new Error("Invalid Velopack release feed.");
  }
  return parsed.Assets.map((entry: unknown) => {
    if (
      !object(entry) ||
      entry.PackageId !== "Goldfinch" ||
      typeof entry.Version !== "string" ||
      (entry.Type !== "Full" && entry.Type !== "Delta") ||
      typeof entry.FileName !== "string" ||
      typeof entry.SHA256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(entry.SHA256) ||
      typeof entry.Size !== "number" ||
      !Number.isSafeInteger(entry.Size) ||
      entry.Size <= 0
    ) {
      throw new Error("Invalid Velopack release feed asset.");
    }
    return {
      PackageId: entry.PackageId,
      Version: entry.Version,
      Type: entry.Type,
      FileName: entry.FileName,
      SHA256: entry.SHA256,
      Size: entry.Size,
    };
  });
}

export async function inspectReleaseFeed(
  directory: string,
  version: string,
  phase: "before" | "after",
  previous?: string,
) {
  const target = parseVersion(version);
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => name.toLowerCase().endsWith(".nupkg"));
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT" &&
      phase === "before"
    ) {
      return undefined;
    }
    throw error;
  }
  if (names.length === 0 && phase === "before") {
    try {
      if ((await readAssets(directory)).length > 0) {
        throw new Error("The release feed exists but its predecessor packages are missing.");
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    return undefined;
  }
  const assets = await readAssets(directory);
  if (phase === "after" && assets.length !== names.length) {
    throw new Error("The generated Velopack feed does not match the package files.");
  }
  const found: Asset[] = [];
  for (const name of names) {
    const matches = assets.filter((entry) => entry.FileName === name);
    if (matches.length !== 1 || !matches[0]) {
      throw new Error(`The Velopack feed must identify ${name} exactly once.`);
    }
    const asset = matches[0];
    const packagePath = join(directory, name);
    const actualVersion = await metadata(packagePath);
    const parsed = parseVersion(asset.Version);
    const order = Bun.semver.order(asset.Version, version);
    if (
      actualVersion !== asset.Version ||
      name !== packageName(asset.Version, asset.Type) ||
      (!target.prerelease && parsed.prerelease) ||
      order > 0 ||
      (phase === "before" && order === 0) ||
      (await stat(packagePath)).size !== asset.Size ||
      (await sha256(packagePath)) !== asset.SHA256.toLowerCase()
    ) {
      throw new Error(`Invalid or incompatible Velopack asset: ${name}.`);
    }
    found.push(asset);
  }
  const prior = found
    .filter((entry) => entry.Type === "Full" && Bun.semver.order(entry.Version, version) < 0)
    .sort((left, right) => Bun.semver.order(right.Version, left.Version))[0];
  if (phase === "before") {
    const expected = assets
      .filter(
        (entry) =>
          entry.Type === "Full" &&
          (target.prerelease || !parseVersion(entry.Version).prerelease) &&
          Bun.semver.order(entry.Version, version) < 0,
      )
      .sort((left, right) => Bun.semver.order(right.Version, left.Version))[0];
    if (expected && expected.Version !== prior?.Version) {
      throw new Error(
        `The latest compatible predecessor package is missing: ${expected.FileName}.`,
      );
    }
    if (!prior)
      throw new Error("No compatible full predecessor is present in the release directory.");
    return prior.Version;
  }
  if (!found.some((entry) => entry.Type === "Full" && entry.Version === version)) {
    throw new Error(`The generated feed is missing the full package for ${version}.`);
  }
  if (previous !== prior?.Version) {
    throw new Error("The Velopack predecessor changed during packaging.");
  }
  if (previous && !found.some((entry) => entry.Type === "Delta" && entry.Version === version)) {
    throw new Error(`The generated feed is missing the delta package for ${version}.`);
  }
  const portable = await stat(join(directory, "Goldfinch-win-Portable.zip"));
  if (!portable.isFile() || portable.size === 0) {
    throw new Error("The generated Velopack portable ZIP is missing or empty.");
  }
  return prior?.Version;
}
