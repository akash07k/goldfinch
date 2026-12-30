import { expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { validateDebugActionResult } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../pi/test-fixture";
import { eventReader } from "../test-support/streams";
import { testTempRoot } from "../test-support/temp";
import { startBackendRuntime } from "./startup";

it.each([false, true])(
  "starts a configured remote listener with the shared runtime (model: %s)",
  async (withModel) => {
    await fixture(withModel);
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-remote-startup-"));
    try {
      const frontend = join(root, "frontend");
      const runDirectory = join(root, "logs");
      await mkdir(frontend);
      await mkdir(runDirectory);
      await writeFile(join(frontend, "index.html"), "<h1>Remote Goldfinch</h1>");
      const runtime = await startBackendRuntime(
        {
          type: "start",
          dataRoot: join(root, "data"),
          runDirectory,
          runId: "test-run",
          soundsDirectory: join(root, "sounds"),
          appVersion: "0.1.0",
        },
        new AbortController().signal,
        (error) => {
          throw error;
        },
        undefined,
        undefined,
        { hostname: "127.0.0.1", port: 0, frontend },
      );
      try {
        allowFixtureOrigin(runtime.endpoint);
        expect(await (await fetch(runtime.endpoint)).text()).toContain("Remote Goldfinch");
        const claim = await fetch(`${runtime.endpoint}/api/controller`, { method: "POST" });
        const { id } = (await claim.json()) as { id: string };
        const profile = await fetch(`${runtime.endpoint}/api/settings/pi-profile`, {
          headers: { "x-goldfinch-controller": id },
        });
        expect(profile.status).toBe(200);
        if (withModel) {
          const chat = await fetch(`${runtime.endpoint}/api/conversation/open`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-goldfinch-controller": id,
              origin: runtime.endpoint,
            },
            body: JSON.stringify({ chat: true }),
          });
          expect(chat.status).toBe(202);
          const selection = await fetch(`${runtime.endpoint}/api/conversation/selection`, {
            headers: { "x-goldfinch-controller": id },
          });
          expect(await selection.json()).toMatchObject({
            selection: { cwd: expect.stringContaining(join(root, "data", "chats")) },
          });
        }
        const updates = await fetch(`${runtime.endpoint}/api/backend-updates`, {
          headers: { "x-goldfinch-controller": id },
        });
        expect(await updates.json()).toEqual({ target: "standalone", includePrerelease: false });
        const response = await fetch(`${runtime.endpoint}/api/events?controller=${id}`);
        const reader = response.body!.getReader();
        const event = await eventReader(reader)();
        expect(event).toContain('"appVersion":"0.1.0"');
        expect(event).toContain(
          `"runtime":${JSON.stringify({ os: process.platform, arch: process.arch, bunVersion: Bun.version })}`,
        );
        await reader.cancel();
        const saved = await fetch(`${runtime.endpoint}/api/settings/debug`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goldfinch-controller": id,
            origin: runtime.endpoint,
          },
          body: JSON.stringify({ debug: true }),
        });
        expect(saved.status).toBe(200);
        expect(validateDebugActionResult(await saved.json()).nativeLogLevel).toBe("unavailable");
      } finally {
        await runtime.close();
      }
    } finally {
      await cleanupFixtures();
      await reset();
      await rm(root, { recursive: true, force: true });
    }
  },
);
