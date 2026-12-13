import { expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../pi/test-fixture";
import { testTempRoot } from "../test-support/temp";
import { startStandalone } from "./standalone";

it("starts independently, persists settings and closes on explicit shutdown", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-"));
  try {
    const frontend = join(root, "web");
    const dataRoot = join(root, "data");
    await mkdir(frontend);
    await writeFile(join(frontend, "index.html"), "standalone frontend");
    const runtime = await startStandalone(
      {
        hostname: "127.0.0.1",
        port: 0,
        dataRoot,
        frontend,
        soundsDirectory: join(root, "sounds"),
        browserOrigins: [],
      },
      "0.1.0",
      new AbortController().signal,
      (error) => {
        throw error;
      },
    );
    try {
      allowFixtureOrigin(runtime.endpoint);
      expect(await (await fetch(runtime.endpoint)).text()).toBe("standalone frontend");
      expect(await Bun.file(join(dataRoot, "settings.toml")).exists()).toBe(true);
      expect((await runtime.prepareQuit()).sessions).toEqual([]);
    } finally {
      await runtime.close();
    }
    await rejects(fetch(runtime.endpoint));
  } finally {
    await cleanupFixtures();
    await reset();
    await rm(root, { recursive: true, force: true });
  }
});

it("reports an incomplete-upload cleanup failure during startup", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-upload-recovery-"));
  try {
    const frontend = join(root, "web");
    const dataRoot = join(root, "data");
    await mkdir(frontend);
    await writeFile(join(frontend, "index.html"), "standalone frontend");
    await mkdir(join(dataRoot, "uploads", "a0000000-0000-4000-8000-000000000001", ".partial"), {
      recursive: true,
    });
    await rejects(
      startStandalone(
        {
          hostname: "127.0.0.1",
          port: 0,
          dataRoot,
          frontend,
          soundsDirectory: join(root, "sounds"),
          browserOrigins: [],
        },
        "0.1.0",
        new AbortController().signal,
        (error) => {
          throw error;
        },
      ),
      /Cannot prepare upload storage/,
    );
  } finally {
    await cleanupFixtures();
    await reset();
    await rm(root, { recursive: true, force: true });
  }
});
