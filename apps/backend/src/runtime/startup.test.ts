import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { reset } from "@logtape/logtape";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { BackendControl, ParentControl } from "contracts";
import { encodeFrame } from "../control/frame";
import * as piSession from "../pi/sessions/session";
import {
  allowFixtureOrigin,
  cleanupFixtures,
  fixture as piFixture,
  loadFaux,
} from "../pi/test-fixture";
import { BackendStartupError, startBackendRuntime } from "./startup";
import { runOwnedBackend } from "./owned";

const fixtures: string[] = [];
const setNativeDebug = async () => {};

async function fixture(): Promise<Extract<ParentControl, { type: "start" }>> {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-runtime-test-"));
  fixtures.push(root);
  const runDirectory = join(root, "logs");
  await mkdir(runDirectory);
  return {
    type: "start",
    dataRoot: join(root, "data"),
    runDirectory,
    runId: "test-run",
    soundsDirectory: join(root, "sounds"),
    appVersion: "0.1.0",
  };
}

afterEach(async () => {
  await cleanupFixtures();
  await reset();
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true });
});

describe("backend startup", () => {
  it("rejects a relative sound resource path", async () => {
    const start = await fixture();
    start.soundsDirectory = "relative-sounds";
    await rejects(
      startBackendRuntime(start, new AbortController().signal, () => {}, setNativeDebug),
      (error: unknown) => error instanceof BackendStartupError && error.kind === "control",
    );
  });

  it("rejects a relative browser frontend path", async () => {
    const start = await fixture();
    start.frontendDirectory = "relative-frontend";
    await rejects(
      startBackendRuntime(start, new AbortController().signal, () => {}, setNativeDebug),
      (error: unknown) => error instanceof BackendStartupError && error.kind === "control",
    );
  });

  it("observes live feedback without a frontend event-stream connection", async () => {
    const start = await fixture();
    const { cwd, agentDir } = await piFixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
    provider.setResponses([fauxAssistantMessage("Fixture answer")]);
    const original = piSession.startPiSession;
    const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
      original({
        ...options,
        bindings: (session) => {
          session.agent.streamFunction = provider.provider.streamSimple;
          return typeof options.bindings === "function"
            ? options.bindings(session)
            : options.bindings;
        },
      }),
    );
    const sent: BackendControl[] = [];
    const input = new PassThrough();
    const ready = Promise.withResolvers<string>();
    const enabled = Promise.withResolvers<void>();
    const canceled = Promise.withResolvers<void>();
    const running = runOwnedBackend({
      input,
      holdOwner: () => ({ close() {} }),
      async send(message) {
        sent.push(message);
        if (message.type === "ready") ready.resolve(message.endpoint);
        if (message.type === "quit-state") enabled.resolve();
        if (message.type === "quit-canceled") canceled.resolve();
      },
      start: startBackendRuntime,
    });
    try {
      input.write(encodeFrame(new TextEncoder().encode(JSON.stringify(start))));
      const endpoint = await ready.promise;
      allowFixtureOrigin(endpoint);
      input.write(
        encodeFrame(
          new TextEncoder().encode(JSON.stringify({ type: "enable-conversation-feedback" })),
        ),
      );
      input.write(encodeFrame(new TextEncoder().encode(JSON.stringify({ type: "prepare-quit" }))));
      await enabled.promise;
      input.write(encodeFrame(new TextEncoder().encode(JSON.stringify({ type: "cancel-quit" }))));
      await canceled.promise;
      const post = (path: string, value: unknown) =>
        fetch(`${endpoint}/api/conversation/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: endpoint },
          body: JSON.stringify(value),
        });
      const opened = await post("open", { cwd });
      expect(opened.status).toBe(202);
      const { sessionId } = (await opened.json()) as { sessionId: string };
      const deadline = Date.now() + 5000;
      while (true) {
        const response = await post("prompt", { sessionId, text: "Hello" });
        if (response.status === 202) break;
        expect(response.status).toBe(409);
        if (Date.now() > deadline) throw new Error("Timed out waiting for the fixture session");
        await Bun.sleep(10);
      }
      while (
        !sent.some(
          (message) =>
            message.type === "conversation-feedback" && message.feedback.kind === "completion",
        )
      ) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for feedback");
        await Bun.sleep(10);
      }
      const events = sent.flatMap((message) =>
        message.type === "conversation-feedback" ? [message.feedback] : [],
      );
      expect(events.filter((event) => event.kind === "submission")).toHaveLength(1);
      expect(events.filter((event) => event.kind === "completion")).toHaveLength(1);
      expect(sent.filter((message) => message.type === "backend-failure")).toEqual([]);
    } finally {
      input.end();
      try {
        await running;
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("initializes settings, logs and listener, then closes the active stream", async () => {
    const start = await fixture();
    const errors: Error[] = [];
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      (error) => errors.push(error),
      setNativeDebug,
    );
    try {
      const response = await fetch(`${runtime.endpoint}/api/events`);
      const reader = response.body!.getReader();
      const event = new TextDecoder().decode((await reader.read()).value);
      expect(event).toContain('"appVersion":"0.1.0"');
      expect(event).toContain('"debug":false');
      expect(runtime.debug).toBe(false);
      await Promise.all([runtime.close(), runtime.close()]);
      expect((await reader.read()).done).toBe(true);
    } finally {
      await runtime.close();
    }
    expect(await readFile(join(start.runDirectory, "backend.log"), "utf8")).toContain(
      "Backend ready",
    );
    expect(errors).toEqual([]);
  });

  it("saves debug changes, reports native failure and preserves external edits", async () => {
    const start = await fixture();
    const errors: Error[] = [];
    const nativeChanges: boolean[] = [];
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      (error) => errors.push(error),
      async (debug) => {
        nativeChanges.push(debug);
        throw new Error("native control failed");
      },
    );
    try {
      const reader = (await fetch(`${runtime.endpoint}/api/events`)).body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toContain('"debug":false');
      const post = (debug: boolean) =>
        fetch(`${runtime.endpoint}/api/settings/debug`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify({ debug }),
        });
      const saved = await post(true);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({
        settings: { schemaVersion: 1, logging: { debug: true } },
        nativeLogLevel: "failed",
      });
      expect(decoder.decode((await reader.read()).value)).toContain('"debug":true');
      const path = join(start.dataRoot, "settings.toml");
      expect(Bun.TOML.parse(await readFile(path, "utf8"))).toEqual({
        schemaVersion: 1,
        logging: { debug: true },
      });
      expect(nativeChanges).toEqual([true]);
      expect(errors[0]?.message).toBe("Cannot update the native logging level.");

      const external = "schemaVersion = 1\n[logging]\ndebug = false\n# external edit\n";
      await writeFile(path, external);
      const conflict = await post(false);
      expect(conflict.status).toBe(500);
      expect(await conflict.json()).toEqual({
        error: {
          code: "settings-save-failed",
          message: expect.stringContaining("changed outside Goldfinch"),
        },
      });
      expect(await readFile(path, "utf8")).toBe(external);
      expect(nativeChanges).toEqual([true]);
      expect(errors).toHaveLength(1);
      await reader.cancel();
    } finally {
      await runtime.close();
    }
  });

  it.each([
    ['schemaVersion = 1\n[logging]\ndebug = "private-value"\n', "value"],
    ["schemaVersion = 2\n[logging]\ndebug = false\n", "version"],
    ["schemaVersion = 1\nprivate-key = 1\n[logging]\ndebug = false\n", "key"],
    ["schemaVersion = 1\n[logging]\ndebug = false\nprivate-key = 1\n", "key"],
    ['schemaVersion = "private-syntax\n', "syntax"],
  ])("reports a safe invalid-settings cause and preserves the file: %#", async (invalid, cause) => {
    const start = await fixture();
    await mkdir(start.dataRoot);
    const path = join(start.dataRoot, "settings.toml");
    await writeFile(path, invalid);
    await rejects(
      startBackendRuntime(start, new AbortController().signal, () => {}, setNativeDebug),
      (error: unknown) =>
        error instanceof BackendStartupError &&
        error.kind === "invalid-settings" &&
        error.path === path &&
        error.message.toLowerCase().includes(cause) &&
        !error.message.includes("private-"),
    );
    expect(await readFile(path, "utf8")).toBe(invalid);
  });

  it("reports invalid UTF-8 at startup without altering the file", async () => {
    const start = await fixture();
    await mkdir(start.dataRoot);
    const path = join(start.dataRoot, "settings.toml");
    const bytes = Buffer.from([0xff]);
    await writeFile(path, bytes);
    await rejects(
      startBackendRuntime(start, new AbortController().signal, () => {}, setNativeDebug),
      (error: unknown) =>
        error instanceof BackendStartupError &&
        error.kind === "invalid-settings" &&
        error.path === path &&
        error.message.includes("UTF-8"),
    );
    expect(await readFile(path)).toEqual(bytes);
  });

  it("sends the safe settings cause and path over the owned control channel", async () => {
    const start = await fixture();
    await mkdir(start.dataRoot);
    const path = join(start.dataRoot, "settings.toml");
    const invalid = "schemaVersion = 1\nprivate-key = 1\n[logging]\ndebug = false\n";
    await writeFile(path, invalid);
    const sent: BackendControl[] = [];
    const input = new PassThrough();
    const running = runOwnedBackend({
      input,
      holdOwner: () => ({ close() {} }),
      async send(message) {
        sent.push(message);
      },
      start: startBackendRuntime,
    });
    input.write(encodeFrame(new TextEncoder().encode(JSON.stringify(start))));
    await rejects(running, (error: unknown) => error instanceof BackendStartupError);
    expect(sent).toContainEqual({
      type: "startup-failure",
      kind: "invalid-settings",
      message: "The settings file contains an unsupported key.",
      path,
    });
    expect(JSON.stringify(sent)).not.toContain("private-key");
    expect(await readFile(path, "utf8")).toBe(invalid);
  });

  it("logs safe settings-save failures while ignoring legacy drafts", async () => {
    const start = await fixture();
    const errors: Error[] = [];
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      (error) => errors.push(error),
      setNativeDebug,
    );
    try {
      const settingsPath = join(start.dataRoot, "settings.toml");
      await writeFile(settingsPath, 'private-settings-content = "secret"\n');
      for (const [path, body] of [
        ["debug", { debug: true }],
        ["composer", { sendKey: "ctrl-enter" }],
      ] as const) {
        const response = await fetch(`${runtime.endpoint}/api/settings/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(500);
        expect(await response.json()).toMatchObject({
          error: {
            code: "settings-save-failed",
            message: expect.stringContaining("changed outside Goldfinch"),
          },
        });
      }

      const legacyPath = join(start.dataRoot, "conversation.json");
      const legacy = '{"draft":"private-draft",';
      await writeFile(legacyPath, legacy);
      const response = await fetch(`${runtime.endpoint}/api/conversation/selection`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ selection: null });
      expect(await readFile(legacyPath, "utf8")).toBe(legacy);
      expect(errors).toEqual([]);
    } finally {
      await runtime.close();
    }

    const log = await readFile(join(start.runDirectory, "backend.log"), "utf8");
    const records = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: "ERROR",
          properties: expect.objectContaining({
            operation: "settings-save",
            preference: "debug",
            reason: "conflict",
          }),
        }),
        expect.objectContaining({
          level: "ERROR",
          properties: expect.objectContaining({
            operation: "settings-save",
            preference: "composer",
            reason: "conflict",
          }),
        }),
      ]),
    );
    expect(log).not.toContain("private-settings-content");
    expect(log).not.toContain("private-draft");
  });

});
