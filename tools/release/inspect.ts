import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const privateNames = new Set([".git", ".stepgate", ".underlay", ".ssh", ".env"]);

export function inspectionBuildPaths() {
  return [
    process.cwd(),
    homedir(),
    join(tmpdir(), "goldfinch-"),
    ...[process.env.CARGO_HOME, process.env.RUSTUP_HOME]
      .filter((path): path is string => Boolean(path))
      .map((path) => resolve(path)),
  ];
}

export async function inspectArtifact(
  directory: string,
  buildPaths: string[],
  mode: "content" | "delta" = "content",
) {
  if (!buildPaths.length || buildPaths.some((path) => !path.trim())) {
    throw new Error("Known build paths are required for artifact inspection.");
  }
  if (!(await lstat(directory)).isDirectory()) {
    throw new Error("The artifact inspection path is not a directory.");
  }
  const patterns = [
    ...new Set(
      buildPaths.flatMap((path) =>
        [path, path.toLowerCase(), path.toUpperCase()].flatMap((variant) => [
          variant,
          variant.replaceAll("\\", "/"),
          variant.replaceAll("\\", "\\\\"),
        ]),
      ),
    ),
  ].flatMap((path) => [
    Buffer.from(path).toString("latin1").toLowerCase(),
    Buffer.from(path, "utf16le").toString("latin1").toLowerCase(),
  ]);
  const overlap = Math.max(...patterns.map((pattern) => pattern.length)) - 1;
  let files = 0;

  async function walk(path: string) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const name = entry.name.toLowerCase();
      const target = join(path, entry.name);
      const artifactPath = relative(directory, target);
      if (privateNames.has(name) || name.startsWith(".env.")) {
        throw new Error(`Artifact contains a private-file indicator: ${artifactPath}`);
      }
      if (
        entry.isFile() &&
        (/\.(?:zip|nupkg|tar|tgz|gz|7z|xz|zst)$/.test(name) ||
          (mode !== "delta" && /\.(?:diff|zsdiff)$/.test(name)))
      ) {
        throw new Error(
          `Artifact contains an uninspected nested archive or delta: ${artifactPath}`,
        );
      }
      if (entry.isDirectory()) {
        await walk(target);
      } else if (entry.isFile()) {
        files++;
        let previous = "";
        for await (const chunk of createReadStream(target)) {
          const text = previous + Buffer.from(chunk).toString("latin1").toLowerCase();
          if (patterns.some((pattern) => text.includes(pattern))) {
            throw new Error(`Artifact contains a known build path: ${artifactPath}`);
          }
          previous = text.slice(-overlap);
        }
      } else {
        throw new Error(`Unsupported artifact entry: ${artifactPath}`);
      }
    }
  }
  await walk(directory);
  if (!files) throw new Error("The extracted artifact is empty.");
}
