import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { assetDetails, requireDraft, validateDraft } from "./draft";

export type ReleaseHost = {
  find(tag: string): Promise<unknown>;
  create(tag: string, prerelease: boolean, notesFile: string): Promise<unknown>;
  read(id: number): Promise<unknown>;
  upload(tag: string, path: string): Promise<void>;
  download(tag: string, name: string, directory: string): Promise<void>;
  deleteAsset(id: number): Promise<void>;
  publish(tag: string): Promise<void>;
};

function assetRevision(asset: Record<string, unknown> & { name: string }) {
  const { id, name, size, state, digest } = asset;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof state !== "string" ||
    (digest !== null && typeof digest !== "string")
  ) {
    throw new Error(`Invalid draft release asset: ${name}`);
  }
  return { id, name, size, state, digest };
}

export async function publishRelease(
  host: ReleaseHost,
  metadata: { tag: string; prerelease: boolean; notes: string },
  paths: string[],
  confirmReplacement?: (assets: string[]) => Promise<boolean>,
  verifyRelease?: () => Promise<void>,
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
    const draft = requireDraft(
      release,
      metadata.tag,
      metadata.prerelease,
      metadata.notes,
      expected,
    );
    if (typeof draft.id !== "number" || !Number.isSafeInteger(draft.id) || draft.id <= 0) {
      throw new Error("Invalid GitHub release ID.");
    }
    const id = draft.id;
    let revisions = draft.assets.map(assetRevision).sort((a, b) => a.id - b.id);
    if (new Set(revisions.map((asset) => asset.id)).size !== revisions.length) {
      throw new Error("The draft release asset IDs are not unique.");
    }
    const existing = new Set(revisions.map((asset) => asset.name));
    const existingDirectory = join(root, "existing");
    await mkdir(existingDirectory);
    const conflicts: string[] = [];
    for (const asset of revisions) {
      if (asset.state !== "uploaded" || asset.size === 0) {
        conflicts.push(asset.name);
        continue;
      }
      await host.download(metadata.tag, asset.name, existingDirectory);
      const [downloaded] = await assetDetails([join(existingDirectory, asset.name)]);
      const wanted = expected.find((item) => item.name === asset.name);
      if (!wanted || downloaded?.size !== wanted.size || downloaded.digest !== wanted.digest) {
        conflicts.push(asset.name);
      }
    }
    if (conflicts.length) {
      if (!confirmReplacement || !(await confirmReplacement(conflicts))) {
        throw new Error(
          `Existing draft release asset does not match: ${conflicts.join(", ")}. No assets were replaced.`,
        );
      }
      await verifyRelease?.();
      for (const conflict of conflicts) {
        const current = requireDraft(
          await host.read(id),
          metadata.tag,
          metadata.prerelease,
          metadata.notes,
          expected,
        );
        const currentRevisions = current.assets.map(assetRevision).sort((a, b) => a.id - b.id);
        if (current.id !== id || JSON.stringify(currentRevisions) !== JSON.stringify(revisions)) {
          throw new Error("The draft release changed while awaiting asset replacement.");
        }
        const asset = revisions.find((item) => item.name === conflict);
        if (!asset) throw new Error(`The draft release asset disappeared: ${conflict}`);
        const path = paths.find((item) => basename(item) === conflict);
        const wanted = expected.find((item) => item.name === conflict);
        if (!path || !wanted) throw new Error(`Unexpected draft release asset: ${conflict}`);
        await host.deleteAsset(asset.id);
        await host.upload(metadata.tag, path);
        const updated = requireDraft(
          await host.read(id),
          metadata.tag,
          metadata.prerelease,
          metadata.notes,
          expected,
        );
        const updatedRevisions = updated.assets.map(assetRevision).sort((a, b) => a.id - b.id);
        const replacement = updatedRevisions.find((item) => item.name === conflict);
        if (
          updated.id !== id ||
          !replacement ||
          replacement.state !== "uploaded" ||
          replacement.size !== wanted.size ||
          (replacement.digest !== null && replacement.digest !== wanted.digest) ||
          JSON.stringify(updatedRevisions.filter((item) => item.name !== conflict)) !==
            JSON.stringify(revisions.filter((item) => item.id !== asset.id))
        ) {
          throw new Error("The draft release changed during asset replacement.");
        }
        revisions = updatedRevisions;
      }
    }
    for (const path of paths) {
      const current = requireDraft(
        await host.read(id),
        metadata.tag,
        metadata.prerelease,
        metadata.notes,
        expected,
      );
      const present = current.assets.some((asset) => asset.name === basename(path));
      if (present !== existing.has(basename(path))) {
        throw new Error(`Draft release asset changed during publication: ${basename(path)}`);
      }
      if (!present) await host.upload(metadata.tag, path);
    }
    const downloadedDirectory = join(root, "downloaded");
    await mkdir(downloadedDirectory);
    for (const path of paths)
      await host.download(metadata.tag, basename(path), downloadedDirectory);
    const downloaded = await assetDetails(
      paths.map((path) => join(downloadedDirectory, basename(path))),
    );
    release = await host.read(id);
    validateDraft(release, metadata.tag, metadata.prerelease, metadata.notes, expected, downloaded);
    await verifyRelease?.();
    await host.publish(metadata.tag);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
