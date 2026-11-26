import { afterEach, describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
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
import { startFoundationListener as startListener } from "./listener";

const fixtures: string[] = [];
function startFoundationListener(
  frontendDirectory: string,
  getState: Parameters<typeof startListener>[1],
  reportError: Parameters<typeof startListener>[2],
  updateDebug: Parameters<typeof startListener>[3],
  soundsDirectory = join(frontendDirectory, "..", "backend", "sounds"),
) {
  const root = mkdtempSync(join(tmpdir(), "goldfinch-listener-data-"));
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
  const root = await mkdtemp(join(tmpdir(), "goldfinch-listener-test-"));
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
        join(tmpdir(), "goldfinch-unused-sounds"),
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
      join(tmpdir(), "goldfinch-unused-sounds"),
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

});
