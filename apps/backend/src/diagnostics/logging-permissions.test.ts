import { afterEach, expect, it } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { payloadDirectory } from "../test-support/logging";
import { testTempRoot } from "../test-support/temp";
import { startBackendLogging } from "./logging";

const fixtures: string[] = [];

afterEach(async () => {
  await reset();
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true });
});

it.skipIf(process.platform !== "linux")(
  "keeps new and rotated payloads in a private directory",
  async () => {
    const previous = process.umask(0);
    try {
      const root = await mkdtemp(join(testTempRoot(), "goldfinch-payload-mode-"));
      fixtures.push(root);
      await chmod(root, 0o777);
      const existing = join(root, "payload.log");
      await writeFile(existing, "old log");
      await chmod(existing, 0o644);
      const errors: Error[] = [];
      const logging = await startBackendLogging(root, "run-id", true, (error) =>
        errors.push(error),
      );
      try {
        logging.setFullPayload(true);
        for (let index = 0; index < 5; index++) {
          logging.logger.payload("event", { index, text: "x".repeat(2 * 1024 * 1024) });
        }
      } finally {
        await logging.close();
      }
      const directory = await payloadDirectory(root);
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
      expect(
        (await readdir(directory)).filter((name) => name.startsWith("payload.log")).length,
      ).toBeGreaterThan(1);
      expect(await readFile(join(directory, "payload.log"), "utf8")).toContain('"event"');
      expect(await readFile(existing, "utf8")).toBe("old log");
      expect((await stat(existing)).mode & 0o777).toBe(0o644);
      expect(errors).toEqual([]);
    } finally {
      process.umask(previous);
    }
  },
  30_000,
);
