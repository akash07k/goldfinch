import { afterEach, describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  defaultSettings,
  validateConversationEvent,
  type ConversationState,
  type FoundationStateEvent,
  type Settings,
} from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../pi/test-fixture";
import { testTempRoot } from "../test-support/temp";
import { startFoundationListener as startListener } from "./listener";

const fixtures: string[] = [];
function startFoundationListener(
  frontendDirectory: string,
  getState: Parameters<typeof startListener>[1],
  reportError: Parameters<typeof startListener>[2],
  updateDebug: Parameters<typeof startListener>[3],
  soundsDirectory = join(frontendDirectory, "..", "backend", "sounds"),
) {
  const root = mkdtempSync(join(testTempRoot(), "goldfinch-listener-data-"));
  fixtures.push(root);
  return startListener(
    soundsDirectory,
    getState,
    reportError,
    updateDebug,
    root,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async () => {
      throw new Error("Unexpected session roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
}
const unusedUpdate = async () => {
  throw new Error("Unexpected debug action");
};

async function frontendFixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-listener-test-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(join(frontend, "api"), { recursive: true });
  await writeFile(join(frontend, "index.html"), "<h1>Goldfinch</h1>");
  await writeFile(join(frontend, "api", "unknown"), "not an API response");
  await writeFile(join(root, "secret.txt"), "not frontend");
  return frontend;
}

function eventReader(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  const decoder = new TextDecoder();
  let buffer = "";
  return async () => {
    while (!buffer.includes("\n\n")) {
      const result = await reader.read();
      if (result.done) throw new Error("Expected an event, but the stream ended");
      buffer += decoder.decode(result.value, { stream: true });
    }
    const end = buffer.indexOf("\n\n") + 2;
    const event = buffer.slice(0, end);
    buffer = buffer.slice(end);
    return event;
  };
}

afterEach(async () => {
  await cleanupFixtures();
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true });
});

describe("foundation listener", () => {
  it("does not serve frontend files", async () => {
    await fixture();
    const listener = await startFoundationListener(
      await frontendFixture(),
      () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
      (error) => {
        throw error;
      },
      unusedUpdate,
    );
    try {
      allowFixtureOrigin(listener.endpoint);
      for (const path of ["/", "/index.html", "/api/unknown", "/secret.txt"]) {
        expect((await fetch(`${listener.endpoint}${path}`)).status).toBe(404);
      }
    } finally {
      await listener.close();
    }
  });

  it("finds bundled themes in the configured sound directory", async () => {
    const frontend = await frontendFixture();
    const sounds = join(frontend, "..", "sound-resources");
    await mkdir(join(sounds, "finch"), { recursive: true });
    const listener = await startFoundationListener(
      frontend,
      () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
      (error) => {
        throw error;
      },
      unusedUpdate,
      sounds,
    );
    try {
      const response = await fetch(`${listener.endpoint}/api/settings/sound-themes`);
      expect(await response.json()).toEqual({ themes: ["finch"] });
    } finally {
      await listener.close();
    }
  });

  it.each(["deleted", "canceled", "reappeared"] as const)(
    "finishes the native deletion reservation when the outcome is %s",
    async (outcome) => {
      const { root, cwd } = await fixture();
      const manager = SessionManager.create(cwd, join(root, "sessions"));
      manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
      const sessionFile = manager.getSessionFile()!;
      const sessionId = manager.getSessionId();
      const legacy = JSON.stringify({
        cwd,
        sessionFile,
        persistence: "persisted",
        draft: "Keep my draft",
      });
      await writeFile(join(root, "conversation.json"), legacy);
      const listener = await startListener(
        join(testTempRoot(), "goldfinch-unused-sounds"),
        () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
        (error) => {
          throw error;
        },
        unusedUpdate,
        root,
        unusedUpdate,
        unusedUpdate,
        unusedUpdate,
        unusedUpdate,
      );
      try {
        allowFixtureOrigin(listener.endpoint);
        const identity = { cwd, sessionFile, sessionId };
        const response = await fetch(`${listener.endpoint}/api/conversation/deletion`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "prepare", ...identity }),
        });
        expect(response.status).toBe(202);
        const { token } = (await response.json()) as { token: string };
        expect(await listener.beginDeletion({ ...identity, token })).toBe(token);
        if (outcome === "deleted") await unlink(sessionFile);
        if (outcome === "reappeared") {
          const contents = await readFile(sessionFile, "utf8");
          await unlink(sessionFile);
          await writeFile(sessionFile, contents);
          await rejects(listener.finishDeletion(token, true), /file exists again/i);
          await listener.finishDeletion(token, false);
        } else {
          await listener.finishDeletion(token, outcome === "deleted");
        }
        expect(await Bun.file(sessionFile).exists()).toBe(outcome !== "deleted");
        expect(await readFile(join(root, "conversation.json"), "utf8")).toBe(legacy);
        if (outcome === "canceled") {
          const next = await listener.beginDeletion(identity);
          await listener.finishDeletion(next, false);
        } else if (outcome === "reappeared") {
          expect(await readFile(sessionFile, "utf8")).toContain(sessionId);
          expect(() => listener.beginDeletion(identity)).toThrow(/already in progress/i);
          await unlink(sessionFile);
          await listener.finishDeletion(token, true);
          expect(await readFile(join(root, "conversation.json"), "utf8")).toBe(legacy);
        }
      } finally {
        await listener.close();
      }
    },
  );

  it("ignores old draft-recovery records during Quit without changing them", async () => {
    const { root, cwd } = await fixture();
    const selection = JSON.stringify({
      cwd,
      sessionFile: join(root, "second.jsonl"),
      persistence: "unpersisted",
      draft: "second",
    });
    await writeFile(join(root, "conversation.json"), selection);
    const listener = await startListener(
      join(testTempRoot(), "goldfinch-unused-sounds"),
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      (error) => {
        throw error;
      },
      unusedUpdate,
      root,
      async () => {
        throw new Error("Unexpected composer action");
      },
      async () => {
        throw new Error("Unexpected session roots action");
      },
      async () => {
        throw new Error("Unexpected navigation action");
      },
      async () => {
        throw new Error("Unexpected accessibility action");
      },
    );
    try {
      expect(await listener.prepareQuit()).toEqual({
        sessions: [],
        drafts: { status: "ready", atRisk: 0 },
      });
      listener.cancelQuit();
      const path = join(root, "unsent-draft.toml");
      const recoveryPath = join(root, "deletion-recovery.json");
      await writeFile(path, "invalid = [");
      await writeFile(recoveryPath, "{invalid");
      expect(await listener.prepareQuit()).toEqual({
        sessions: [],
        drafts: { status: "ready", atRisk: 0 },
      });
      listener.cancelQuit();
      expect(await readFile(path, "utf8")).toBe("invalid = [");
      expect(await readFile(recoveryPath, "utf8")).toBe("{invalid");
      expect(await readFile(join(root, "conversation.json"), "utf8")).toBe(selection);
    } finally {
      await listener.close();
    }
  });

  it("closes promptly with an idle connection that has not sent a request", async () => {
    const listener = await startFoundationListener(
      await frontendFixture(),
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      (error) => {
        throw error;
      },
      unusedUpdate,
    );
    const url = new URL(listener.endpoint);
    const socket = createConnection({ host: url.hostname, port: Number(url.port) });
    let closing: Promise<void> | undefined;
    try {
      await once(socket, "connect");
      closing = listener.close();
      const closed = await Promise.race([
        closing.then(() => true),
        Bun.sleep(4_000).then(() => false),
      ]);
      expect(closed).toBe(true);
    } finally {
      socket.destroy();
      await (closing ?? listener.close());
    }
  });

  it.each(["connected", "disconnected"])(
    "finishes an active settings request when its client is %s",
    async (client) => {
      let release = () => {};
      let entered = () => {};
      let finished = false;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const errors: Error[] = [];
      const listener = await startFoundationListener(
        await frontendFixture(),
        () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
        (error) => errors.push(error),
        async () => {
          entered();
          await gate;
          finished = true;
          return { settings: defaultSettings, nativeLogLevel: "sent" };
        },
      );
      const url = new URL(listener.endpoint);
      const socket = createConnection({ host: url.hostname, port: Number(url.port) });
      let closing: Promise<void> | undefined;
      try {
        await once(socket, "connect");
        const controller = new AbortController();
        const response = fetch(`${listener.endpoint}/api/settings/debug`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ debug: true }),
          signal: controller.signal,
        });
        await started;
        if (client === "disconnected") {
          controller.abort();
          await rejects(response, { name: "AbortError" });
          await Bun.sleep(100);
        }
        let closed = false;
        closing = listener.close().then(() => {
          closed = true;
        });
        await Bun.sleep(100);
        expect(closed).toBe(false);
        release();
        if (client === "connected") expect((await response).status).toBe(200);
        await closing;
        expect(finished).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        release();
        socket.destroy();
        await (closing ?? listener.close());
      }
    },
  );

  it("reports a genuine settings failure while shutdown is pending", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const listener = await startFoundationListener(
      await frontendFixture(),
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      (error) => {
        throw error;
      },
      async () => {
        entered.resolve();
        await release.promise;
        throw new Error("Cannot save preference");
      },
    );
    allowFixtureOrigin(listener.endpoint);
    let closing: Promise<void> | undefined;
    try {
      const response = fetch(`${listener.endpoint}/api/settings/debug`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ debug: true }),
      });
      await entered.promise;
      closing = listener.close();
      release.resolve();
      const result = await response;
      expect(result.status).toBe(500);
      expect(await result.json()).toEqual({
        error: { code: "settings-save-failed", message: "Cannot save preference" },
      });
      await closing;
    } finally {
      release.resolve();
      await (closing ?? listener.close());
    }
  });

  it.each(["connected", "disconnected"])(
    "finishes permanent deletion cleanup before closing when its client is %s",
    async (client) => {
      const { root, cwd } = await fixture();
      const manager = SessionManager.create(cwd, join(root, "sessions"));
      manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
      const sessionFile = manager.getSessionFile()!;
      const identity = { cwd, sessionFile, sessionId: manager.getSessionId() };
      let settings: Settings = {
        ...defaultSettings,
        navigation: { pinnedDirectories: [], pinnedSessions: [{ cwd, sessionFile }] },
      };
      let release = () => {};
      let entered = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const errors: Error[] = [];
      const listener = await startListener(
        join(testTempRoot(), "goldfinch-unused-sounds"),
        () => ({ type: "foundation-state", appVersion: "0.1.0", settings }),
        (error) => errors.push(error),
        unusedUpdate,
        root,
        unusedUpdate,
        unusedUpdate,
        async (navigation) => {
          entered();
          await gate;
          settings = { ...settings, navigation };
          return settings;
        },
        unusedUpdate,
      );
      let closing: Promise<void> | undefined;
      const controller = new AbortController();
      try {
        allowFixtureOrigin(listener.endpoint);
        const events = await fetch(`${listener.endpoint}/api/events`);
        const reader = events.body!.getReader();
        const nextEvent = eventReader(reader);
        await nextEvent();
        await nextEvent();
        const post = (body: object, signal?: AbortSignal) =>
          fetch(`${listener.endpoint}/api/conversation/deletion`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal,
          });
        const prepared = await post({ action: "prepare", ...identity });
        expect(prepared.status).toBe(202);
        const { token } = (await prepared.json()) as { token: string };
        const deletion = post(
          { action: "delete-permanently", ...identity, token },
          controller.signal,
        );
        void deletion.catch(() => {});
        await started;
        expect(await nextEvent()).toContain("conversation-state");
        if (client === "disconnected") {
          controller.abort();
          await rejects(deletion, { name: "AbortError" });
        }
        let quitSettled = false;
        const quit = listener.prepareQuit().then((result) => {
          quitSettled = true;
          return result;
        });
        let streamEnded = false;
        const event = nextEvent().then(
          (value) => ({ value }),
          (error: unknown) => {
            streamEnded = true;
            return { error };
          },
        );
        closing = listener.close();
        await Bun.sleep(100);
        expect(streamEnded).toBe(false);
        expect(quitSettled).toBe(false);
        expect((await post({ action: "status", token })).status).toBe(503);
        release();
        expect((await quit).drafts.status).toBe("ready");
        const result = await event;
        expect("value" in result && result.value).toContain('"pinnedSessions":[]');
        if (client === "connected") expect((await deletion).status).toBe(200);
        await closing;
        expect(await Bun.file(sessionFile).exists()).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        release();
        controller.abort();
        await (closing ?? listener.close());
      }
    },
  );

  it("cancels a startup trust request through the real HTTP and SSE listener", async () => {
    const { cwd, agentDir } = await fixture();
    const errors: Error[] = [];
    const listener = await startFoundationListener(
      await frontendFixture(),
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      (error) => errors.push(error),
      unusedUpdate,
    );
    try {
      allowFixtureOrigin(listener.endpoint);
      const response = await fetch(`${listener.endpoint}/api/events`);
      const reader = response.body!.getReader();
      const nextEvent = eventReader(reader);
      await nextEvent();
      await nextEvent();
      const post = (path: string, value: unknown) =>
        fetch(`${listener.endpoint}/api/conversation/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(value),
        });
      expect((await post("open", { cwd })).status).toBe(202);
      let waiting: NonNullable<ConversationState["session"]> | undefined;
      while (!waiting) {
        const event = await nextEvent();
        if (event.startsWith("event: notification-")) continue;
        const data = event.split("\n").find((line) => line.startsWith("data: "));
        if (!data) throw new Error("Missing SSE data");
        const parsed = validateConversationEvent(JSON.parse(data.slice(6)));
        if (parsed.type === "conversation-state" && parsed.session?.inputs.length) {
          waiting = parsed.session;
        }
      }
      const request = waiting.inputs[0]!;
      expect(request.method).toBe("project-trust");
      expect(
        (await post("input", { sessionId: request.sessionId, id: request.id, value: null })).status,
      ).toBe(200);
      let event: string;
      do {
        event = await nextEvent();
      } while (!event.includes('"session":null'));
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
      expect(errors).toEqual([]);
      await reader.cancel();
    } finally {
      await listener.close();
    }
  });

  it("keeps a quiet subscription beyond Bun's default idle timeout and closes with it connected", async () => {
    let state: FoundationStateEvent = {
      type: "foundation-state",
      appVersion: "0.1.0",
      settings: structuredClone(defaultSettings),
    };
    const errors: Error[] = [];
    const listener = await startFoundationListener(
      await frontendFixture(),
      () => state,
      (error) => errors.push(error),
      async (debug) => {
        state = { ...state, settings: { ...state.settings, logging: { debug } } };
        return { settings: state.settings, nativeLogLevel: "sent" };
      },
    );
    try {
      expect(listener.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect((await fetch(listener.endpoint)).status).toBe(404);
      expect((await fetch(`${listener.endpoint}/index.html`)).status).toBe(404);
      expect((await fetch(`${listener.endpoint}/api/unknown`)).status).toBe(404);
      expect((await fetch(`${listener.endpoint}/secret.txt`)).status).toBe(404);
      const response = await fetch(`${listener.endpoint}/api/events`);
      const reader = response.body!.getReader();
      const nextEvent = eventReader(reader);
      expect(await nextEvent()).toContain('"debug":false');
      expect(await nextEvent()).toContain('"session":null');
      await Bun.sleep(12_000);
      const update = await fetch(`${listener.endpoint}/api/settings/debug`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ debug: true }),
      });
      expect(update.status).toBe(200);
      expect(await nextEvent()).toContain('"debug":true');
      await listener.close();
      expect((await reader.read()).done).toBe(true);
      await rejects(fetch(`${listener.endpoint}/api/events`));
      expect(errors).toEqual([]);
    } finally {
      await listener.close();
    }
  }, 20_000);

  it("rejects a spoofed host and origin over the real listener", async () => {
    const listener = await startFoundationListener(
      await frontendFixture(),
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      (error) => {
        throw error;
      },
      unusedUpdate,
    );
    try {
      const port = new URL(listener.endpoint).port;
      const response = await fetch(`${listener.endpoint}/api/events`, {
        headers: {
          host: `attacker.example:${port}`,
          origin: `http://attacker.example:${port}`,
        },
      });
      expect(response.status).toBe(403);
    } finally {
      await listener.close();
    }
  });
});
