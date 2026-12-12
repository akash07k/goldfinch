import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { assetDetails, requireDraft, validateDraft } from "./draft";

export type ReleaseHost = {
  find(tag: string): Promise<unknown>;
  create(tag: string, prerelease: boolean, notesFile: string): Promise<unknown>;
  read(id: number): Promise<unknown>;
  upload(tag: string, path: string): Promise<void>;
  download(tag: string, name: string, directory: string): Promise<void>;
  publish(tag: string): Promise<void>;
};

export async function publishRelease(
  host: ReleaseHost,
  metadata: { tag: string; prerelease: boolean; notes: string },
  paths: string[],
) {
  const expected = await assetDetails(paths);
  if (!expected.length || new Set(expected.map((asset) => asset.name)).size !== expected.length) {
    throw new Error("Release asset names must be nonempty and unique.");
  }
  const root = await mkdtemp(join(tmpdir(), "goldfinch-publish-"));
  try {
    let release = await host.find(metadata.tag);
    if (release === undefined) {
      const notes = join(root, "notes.md");
      await writeFile(notes, metadata.notes);
      release = await host.create(metadata.tag, metadata.prerelease, notes);
    }
    const draft = requireDraft(release, metadata.tag, metadata.prerelease);
    if (typeof draft.id !== "number" || !Number.isSafeInteger(draft.id) || draft.id <= 0) {
      throw new Error("Invalid GitHub release ID.");
    }
    const id = draft.id;
    for (const path of paths) {
      requireDraft(await host.read(id), metadata.tag, metadata.prerelease);
      await host.upload(metadata.tag, path);
    }
    for (const path of paths) await host.download(metadata.tag, basename(path), root);
    const downloaded = await assetDetails(paths.map((path) => join(root, basename(path))));
    release = await host.read(id);
    validateDraft(release, metadata.tag, metadata.prerelease, expected, downloaded);
    await host.publish(metadata.tag);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
