import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { allowFixtureOrigin, cleanupFixtures, fixture as piFixture } from "../pi/test-fixture";
import { createRuntimeFixture } from "../test-support/runtime-fixture";
import { startBackendRuntime } from "./startup";

const { create: fixture, cleanup } = createRuntimeFixture();
const setNativeDebug = async () => {};

afterEach(async () => {
  await cleanupFixtures();
  await reset();
  await cleanup();
});

describe("backend startup profile", () => {
  it("applies a saved Pi profile only after restarting the backend", async () => {
    const start = await fixture();
    const previous = process.env.PI_CODING_AGENT_DIR;
    delete process.env.PI_CODING_AGENT_DIR;
    let runtime: Awaited<ReturnType<typeof startBackendRuntime>> | undefined;
    try {
      runtime = await startBackendRuntime(
        start,
        new AbortController().signal,
        () => {},
        setNativeDebug,
      );
      const current = (await (
        await fetch(`${runtime.endpoint}/api/settings/pi-profile`)
      ).json()) as {
        activeDirectory: string;
        pendingRestart: boolean;
      };
      const invalid = await fetch(`${runtime.endpoint}/api/settings/pi-profile`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify({ kind: "directory", path: join(start.dataRoot, "missing") }),
      });
      expect(invalid.status).toBe(422);
      expect(
        await (await fetch(`${runtime.endpoint}/api/settings/pi-profile`)).json(),
      ).toMatchObject({
        choice: { kind: "shared" },
        activeDirectory: current.activeDirectory,
        pendingRestart: false,
      });
      const response = await fetch(`${runtime.endpoint}/api/settings/pi-profile`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify({ kind: "managed" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        choice: { kind: "managed" },
        activeDirectory: current.activeDirectory,
        environmentOverride: false,
        pendingRestart: true,
      });
      await runtime.close();
      runtime = undefined;
      await reset();
      runtime = await startBackendRuntime(
        start,
        new AbortController().signal,
        () => {},
        setNativeDebug,
      );
      const after = await (await fetch(`${runtime.endpoint}/api/settings/pi-profile`)).json();
      expect(after).toMatchObject({
        choice: { kind: "managed" },
        activeDirectory: join(start.dataRoot, "pi-profile"),
        environmentOverride: false,
        pendingRestart: false,
      });
    } finally {
      await runtime?.close();
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous;
    }
  });

  it("reports an environment override without switching running services", async () => {
    const start = await fixture();
    const { agentDir } = await piFixture();
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      () => {},
      setNativeDebug,
    );
    try {
      allowFixtureOrigin(runtime.endpoint);
      const response = await fetch(`${runtime.endpoint}/api/settings/pi-profile`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify({ kind: "managed" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        choice: { kind: "managed" },
        activeDirectory: agentDir,
        environmentOverride: true,
        pendingRestart: false,
      });
      expect(process.env.PI_CODING_AGENT_DIR).toBe(agentDir);
    } finally {
      await runtime.close();
    }
  });
});
