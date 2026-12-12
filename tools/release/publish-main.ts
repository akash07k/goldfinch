import { resolve } from "node:path";
import { inspectReleaseFeed } from "../portable/feed";
import { releaseAssetPaths } from "./assets";
import { githubReleaseHost } from "./github";
import { releaseMetadata } from "./metadata";
import { publishRelease } from "./publish";

const [tag, windows, linux, previous, ...extra] = Bun.argv.slice(2);
if (!tag || !windows || !linux || extra.length) {
  throw new Error(
    "Usage: bun tools\\release\\publish-main.ts <tag> <windows-assets> <linux-assets> [predecessor]",
  );
}
const root = resolve(import.meta.dir, "..", "..");
const metadata = await releaseMetadata(root, tag);
await inspectReleaseFeed(windows, metadata.version, "after", previous);
await publishRelease(
  githubReleaseHost,
  { tag, prerelease: metadata.prerelease, notes: metadata.notes },
  releaseAssetPaths(windows, linux, metadata.version, previous),
);
