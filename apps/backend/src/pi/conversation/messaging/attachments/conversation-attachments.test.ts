import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareAttachments } from "./conversation-attachments";
import { cleanupFixtures, fixture } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("prepares supported images and preserves other files as paths", async () => {
  const { cwd } = await fixture();
  const image = join(cwd, "picture.png");
  const document = join(cwd, "my notes.txt");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(image, png);
  await writeFile(document, "notes");
  const result = await prepareAttachments([
    { type: "file", path: image },
    { type: "file", path: document },
    { type: "image", mimeType: "image/png", data: png.toString("base64") },
  ]);
  expect(result.images).toEqual([
    { type: "image", mimeType: "image/png", data: png.toString("base64") },
    { type: "image", mimeType: "image/png", data: png.toString("base64") },
  ]);
  expect(result.paths).toEqual([`@"${document}"`]);
});

it("rejects a missing, non-file, or relative attachment with its path", async () => {
  const { cwd } = await fixture();
  const missing = join(cwd, "missing.txt");
  const folder = join(cwd, "folder");
  await mkdir(folder);
  for (const path of [missing, folder, "relative.txt"]) {
    await rejects(prepareAttachments([{ type: "file", path }]), (error: Error) =>
      error.message.includes(path),
    );
  }
});
