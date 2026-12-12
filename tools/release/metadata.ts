import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readAppVersion } from "../portable/workspace";
import { parseVersion, releaseNotes } from "./notes";

export async function releaseMetadata(root: string, tag: string) {
  const version = await readAppVersion(root);
  const { prerelease } = parseVersion(version);
  if (tag !== `v${version}`) {
    throw new Error(`Release tag ${tag} does not match manifest version ${version}.`);
  }
  const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
  return { version, prerelease: Boolean(prerelease), notes: releaseNotes(changelog, version) };
}
