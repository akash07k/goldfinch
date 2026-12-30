import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
import { eventUntil } from "../test-support/streams";
import { testTempRoot } from "../test-support/temp";
import { waitFor, within } from "../test-support/wait";
import { BackendStartupError, startBackendRuntime } from "./startup";
import { runOwnedBackend } from "./owned";

const fixtures: string[] = [];
const setNativeDebug = async () => {};

async function fixture(): Promise<Extract<ParentControl, { type: "start" }>> {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-runtime-test-"));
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
      await waitFor(async () => {
        const response = await post("prompt", { sessionId, text: "Hello" });
        if (response.status === 202) return true;
        expect(response.status).toBe(409);
        return false;
      }, "the fixture session to accept the prompt");
      await waitFor(
        () =>
          sent.some(
            (message) =>
              message.type === "conversation-feedback" && message.feedback.kind === "completion",
          ),
        "completion feedback",
      );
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
      const event = await eventUntil(reader, '"appVersion":"0.1.0"');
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
      expect(await eventUntil(reader, '"debug":false')).toContain('"debug":false');
      const post = (debug: boolean) =>
        fetch(`${runtime.endpoint}/api/settings/debug`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify({ debug }),
        });
      const saved = await post(true);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({
        settings: { schemaVersion: 1, logging: { debug: true, fullPayload: false } },
        nativeLogLevel: "failed",
      });
      expect(await eventUntil(reader, '"debug":true')).toContain('"debug":true');
      const path = join(start.dataRoot, "settings.toml");
      expect(Bun.TOML.parse(await readFile(path, "utf8"))).toEqual({
        schemaVersion: 1,
        logging: { debug: true, fullPayload: false },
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

  it("persists the composer preference while preserving existing and externally edited settings", async () => {
    const start = await fixture();
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      () => {},
      setNativeDebug,
    );
    try {
      const post = (body: unknown, origin = runtime.endpoint) =>
        fetch(`${runtime.endpoint}/api/settings/composer`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify(body),
        });
      expect((await post({ sendKey: "ctrl-enter" }, "http://attacker.example")).status).toBe(403);
      expect((await post({ sendKey: "shift-enter" })).status).toBe(400);
      expect((await post({ sendKey: "enter", extra: true })).status).toBe(400);
      const saved = await post({ sendKey: "ctrl-enter" });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({
        schemaVersion: 1,
        logging: { debug: false, fullPayload: false },
        composer: { sendKey: "ctrl-enter" },
      });
      const path = join(start.dataRoot, "settings.toml");
      expect(Bun.TOML.parse(await readFile(path, "utf8"))).toEqual({
        schemaVersion: 1,
        logging: { debug: false, fullPayload: false },
        composer: { sendKey: "ctrl-enter" },
      });
      const debug = await fetch(`${runtime.endpoint}/api/settings/debug`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify({ debug: true }),
      });
      expect(debug.status).toBe(200);
      expect(await debug.json()).toEqual({
        settings: {
          schemaVersion: 1,
          logging: { debug: true, fullPayload: false },
          composer: { sendKey: "ctrl-enter" },
        },
        nativeLogLevel: "sent",
      });
      const stream = await fetch(`${runtime.endpoint}/api/events`);
      const reader = stream.body!.getReader();
      expect(await eventUntil(reader, '"sendKey":"ctrl-enter"')).toContain(
        '"sendKey":"ctrl-enter"',
      );
      await reader.cancel();
      expect((await post({ sendKey: "ctrl-enter", busySend: "invalid" })).status).toBe(400);
      const busyDefault = await post({ sendKey: "ctrl-enter", busySend: "followUp" });
      expect(busyDefault.status).toBe(200);
      expect(await busyDefault.json()).toMatchObject({
        composer: { sendKey: "ctrl-enter", busySend: "followUp" },
      });
      const sendKeyOnly = await post({ sendKey: "enter" });
      expect(sendKeyOnly.status).toBe(200);
      expect(await sendKeyOnly.json()).toMatchObject({
        composer: { sendKey: "enter", busySend: "followUp" },
      });
      expect(Bun.TOML.parse(await readFile(path, "utf8"))).toMatchObject({
        composer: { sendKey: "enter", busySend: "followUp" },
      });
      expect((await post({ sendKey: "enter", questionPresentation: "other" })).status).toBe(400);
      const inline = await post({ sendKey: "enter", questionPresentation: "inline" });
      expect(inline.status).toBe(200);
      expect(await inline.json()).toMatchObject({
        composer: { sendKey: "enter", busySend: "followUp", questionPresentation: "inline" },
      });
      expect((await post({ sendKey: "ctrl-enter" })).status).toBe(200);
      expect(Bun.TOML.parse(await readFile(path, "utf8"))).toMatchObject({
        composer: { sendKey: "ctrl-enter", busySend: "followUp", questionPresentation: "inline" },
      });
      const external = (await readFile(path, "utf8")) + "\n# external edit\n";
      await writeFile(path, external);
      const conflict = await post({ sendKey: "enter" });
      expect(conflict.status).toBe(500);
      expect(await conflict.json()).toEqual({
        error: {
          code: "settings-save-failed",
          message: expect.stringContaining("changed outside Goldfinch"),
        },
      });
      expect(await readFile(path, "utf8")).toBe(external);
    } finally {
      await runtime.close();
    }
  });

  it("persists distinct absolute session roots without losing other settings", async () => {
    const start = await fixture();
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      () => {},
      setNativeDebug,
    );
    try {
      const post = (roots: unknown) =>
        fetch(`${runtime.endpoint}/api/settings/session-roots`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify({ roots }),
        });
      const first = join(start.dataRoot, "sessions-a");
      const second = join(start.dataRoot, "sessions-b");
      const relative = await post([first, "relative"]);
      expect(relative.status).toBe(400);
      expect(await relative.json()).toMatchObject({
        error: { message: "Folder 2 in the list must be an absolute path." },
      });
      const repeated = await post([first, first]);
      expect(await repeated.json()).toMatchObject({
        error: { message: "Folder 2 in the list repeats an earlier folder." },
      });
      const saved = await post([first, second]);
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ sessionRoots: [first, second] });
      const debug = await fetch(`${runtime.endpoint}/api/settings/debug`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify({ debug: true }),
      });
      expect(debug.status).toBe(200);
      const settings = Bun.TOML.parse(
        await readFile(join(start.dataRoot, "settings.toml"), "utf8"),
      );
      expect(settings).toMatchObject({ logging: { debug: true }, sessionRoots: [first, second] });
    } finally {
      await runtime.close();
    }
  });

  it("preserves a newer shortcut while an earlier debug response waits for native logging", async () => {
    const start = await fixture();
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      () => {},
      async () => {
        entered();
        await gate;
      },
    );
    const post = (path: string, value: unknown) =>
      fetch(`${runtime.endpoint}/api/settings/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify(value),
      });
    const debug = post("debug", { debug: true });
    try {
      await within(waiting, "the debug save to reach native logging");
      const shortcut = await post("composer", { sendKey: "ctrl-enter" });
      expect(shortcut.status).toBe(200);
      expect(await shortcut.json()).toEqual({
        schemaVersion: 1,
        logging: { debug: true, fullPayload: false },
        composer: { sendKey: "ctrl-enter" },
      });
      expect(Bun.TOML.parse(await readFile(join(start.dataRoot, "settings.toml"), "utf8"))).toEqual(
        {
          schemaVersion: 1,
          logging: { debug: true, fullPayload: false },
          composer: { sendKey: "ctrl-enter" },
        },
      );
      release();
      const response = await debug;
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        settings: { schemaVersion: 1, logging: { debug: true, fullPayload: false } },
        nativeLogLevel: "sent",
      });
      const reader = (await fetch(`${runtime.endpoint}/api/events`)).body!.getReader();
      expect(await eventUntil(reader, '"sendKey":"ctrl-enter"')).toContain(
        '"sendKey":"ctrl-enter"',
      );
      await reader.cancel();
    } finally {
      release();
      try {
        await debug;
      } finally {
        await runtime.close();
      }
    }
  });

  it("starts without frontend files", async () => {
    await piFixture();
    const start = await fixture();
    const runtime = await startBackendRuntime(
      start,
      new AbortController().signal,
      () => {},
      setNativeDebug,
    );
    await runtime.close();
  });

  it("reports logging initialization failure", async () => {
    const start = await fixture();
    start.runDirectory = join(start.dataRoot, "missing");
    await rejects(
      startBackendRuntime(start, new AbortController().signal, () => {}, setNativeDebug),
      (error: unknown) =>
        error instanceof BackendStartupError &&
        error.kind === "logging" &&
        error.path === start.runDirectory,
    );
  });

  it("does not initialize data after an early stop or with relative paths", async () => {
    const start = await fixture();
    const stopped = new AbortController();
    stopped.abort(new Error("Parent disconnected"));
    await rejects(
      startBackendRuntime(start, stopped.signal, () => {}, setNativeDebug),
      /Parent disconnected/,
    );
    await rejects(readFile(join(start.dataRoot, "settings.toml")));
    start.dataRoot = "relative";
    await rejects(
      startBackendRuntime(start, new AbortController().signal, () => {}, setNativeDebug),
      (error: unknown) => error instanceof BackendStartupError && error.kind === "control",
    );
  });

  it("stops a startup interrupted while settings are loading", async () => {
    const start = await fixture();
    const stopped = new AbortController();
    const starting = startBackendRuntime(start, stopped.signal, () => {}, setNativeDebug);
    stopped.abort(new Error("Parent disconnected"));
    await rejects(starting, /Parent disconnected/);
    await rejects(readFile(join(start.runDirectory, "backend.log")));
  });
});
