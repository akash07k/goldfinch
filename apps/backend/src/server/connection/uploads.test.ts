import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../../test-support/temp";
import { createUploads } from "./uploads";

const roots: string[] = [];
const first = "a0000000-0000-4000-8000-000000000001";
const second = "a0000000-0000-4000-8000-000000000002";

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

async function setup() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-uploads-"));
  roots.push(root);
  const uploads = createUploads(root);
  await uploads.initialize();
  return { root, uploads };
}

it("streams a file into a unique backend path and removes only an unsent upload", async () => {
  const { root, uploads } = await setup();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("first "));
      controller.enqueue(new TextEncoder().encode("second"));
      controller.close();
    },
  });
  const path = await uploads.write(first, "../notes.txt", body);
  expect(path).toBe(join(root, "uploads", first, "file-.._notes.txt"));
  expect(await readFile(path, "utf8")).toBe("first second");
  const retained = await uploads.write(second, "retained.txt", null);
  await uploads.discard(first, "../notes.txt");
  expect(await readFile(retained, "utf8")).toBe("");
  expect(await readdir(join(root, "uploads"))).toEqual([second]);
});

it("cleans interrupted uploads on restart without removing completed files", async () => {
  const { root, uploads } = await setup();
  const retained = await uploads.write(first, "sent.txt", new Blob(["sent"]).stream());
  const partial = join(root, "uploads", second);
  await mkdir(partial);
  await writeFile(join(partial, ".partial"), "unfinished");
  await createUploads(root).initialize();
  expect(await readFile(retained, "utf8")).toBe("sent");
  expect(await readdir(join(root, "uploads"))).toEqual([first]);
});

it("cleans a failed stream and rejects invalid or duplicate identifiers", async () => {
  const { root, uploads } = await setup();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error("Connection interrupted"));
    },
  });
  await rejects(uploads.write(first, "broken.txt", body), /Connection interrupted/);
  expect(await readdir(join(root, "uploads"))).toEqual([]);
  await rejects(uploads.write("../other", "x", null), /Invalid upload/);
  await uploads.write(first, "retained.txt", null);
  await rejects(uploads.write(first, "other.txt", null));
  expect(await readdir(join(root, "uploads", first))).toEqual(["file-retained.txt"]);
});

it("waits for an in-flight upload before discarding it", async () => {
  const { root, uploads } = await setup();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      started.resolve();
      await finish.promise;
      controller.enqueue(new TextEncoder().encode("data"));
      controller.close();
    },
  });
  const upload = uploads.write(first, "pending.txt", body);
  try {
    await started.promise;
    const cleanup = uploads.discard(first, "pending.txt");
    finish.resolve();
    await upload;
    await cleanup;
    expect(await readdir(join(root, "uploads"))).toEqual([]);
  } finally {
    finish.resolve();
  }
});

it.skipIf(process.platform !== "linux")(
  "protects new uploads without changing existing storage",
  async () => {
    const previous = process.umask(0);
    const finish = Promise.withResolvers<void>();
    try {
      const { root, uploads } = await setup();
      const storage = join(root, "uploads");
      expect((await stat(storage)).mode & 0o777).toBe(0o700);
      await chmod(storage, 0o755);
      const legacy = join(storage, "legacy");
      await writeFile(legacy, "existing");
      await chmod(legacy, 0o644);
      await uploads.initialize();
      expect((await stat(storage)).mode & 0o777).toBe(0o755);
      expect((await stat(legacy)).mode & 0o777).toBe(0o644);

      const started = Promise.withResolvers<void>();
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            started.resolve();
            await finish.promise;
            controller.enqueue(new TextEncoder().encode("private"));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const pending = uploads.write(first, "private.txt", body);
      try {
        await started.promise;
        const directory = join(storage, first);
        expect((await stat(directory)).mode & 0o777).toBe(0o700);
        expect((await stat(join(directory, ".partial"))).mode & 0o777).toBe(0o600);
      } finally {
        finish.resolve();
      }
      const path = await pending;
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect(await readFile(path, "utf8")).toBe("private");
    } finally {
      finish.resolve();
      process.umask(previous);
    }
  },
);
