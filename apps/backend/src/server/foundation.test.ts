import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  defaultSettings,
  validateConversationEvent,
  type ConversationState,
  type FoundationStateEvent,
} from "contracts";
import { cleanupFixtures, fixture } from "../pi/test-fixture";
import * as piSession from "../pi/sessions/session";
import { testTempRoot } from "../test-support/temp";
import { createFoundationHandler as createHandler } from "./foundation";

const decoder = new TextDecoder();
const roots: string[] = [];
function createFoundationHandler(
  getState: Parameters<typeof createHandler>[0],
  getAllowedOrigin: Parameters<typeof createHandler>[1],
  reportError: Parameters<typeof createHandler>[2],
  updateDebug: Parameters<typeof createHandler>[3],
) {
  const root = mkdtempSync(join(testTempRoot(), "goldfinch-foundation-test-"));
  roots.push(root);
  return createHandler(
    getState,
    getAllowedOrigin,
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

async function nextEvent(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  const result = await reader.read();
  if (result.done) throw new Error("Expected an event, but the stream ended");
  return decoder.decode(result.value);
}

async function findState(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
  predicate: (session: NonNullable<ConversationState["session"]>) => boolean,
) {
  while (true) {
    const event = await nextEvent(reader);
    if (event.startsWith("event: notification-")) continue;
    const data = event.split("\n").find((line) => line.startsWith("data: "));
    if (!data) throw new Error("Missing SSE data");
    const parsed = validateConversationEvent(JSON.parse(data.slice(6)));
    if (parsed.type === "conversation-state" && parsed.session && predicate(parsed.session)) {
      return parsed.session;
    }
  }
}

function postDebug(
  handler: ReturnType<typeof createFoundationHandler>,
  body: string,
  origin = "http://127.0.0.1:1234",
) {
  return handler.app.request("http://127.0.0.1:1234/api/settings/debug", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body,
  });
}

afterEach(async () => {
  await cleanupFixtures();
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

describe("foundation events", () => {
  it("preserves live Pi message identity across an HTTP stream reconnect", async () => {
    const { cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("session_start", (_event, ctx) => {
         setTimeout(async () => {
           await ctx.ui.input("Emit fixture message");
           pi.sendMessage({ customType: "fixture", content: "fixture message", display: true },
             { triggerTurn: false });
         }, 0);
       });`,
    );
    const errors: Error[] = [];
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      (error) => errors.push(error),
      unusedUpdate,
    );
    const post = (path: string, value: unknown) =>
      handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
      });
    try {
      const reader = (
        await handler.app.request("http://127.0.0.1:1234/api/events")
      ).body!.getReader();
      await nextEvent(reader);
      await nextEvent(reader);
      expect((await post("open", { cwd })).status).toBe(202);
      const request = (await findState(reader, (session) => session.inputs.length > 0)).inputs[0]!;
      expect(
        (await post("input", { sessionId: request.sessionId, id: request.id, value: "emit" }))
          .status,
      ).toBe(200);
      const messageIds: string[] = [];
      const eventTypes: string[] = [];
      while (messageIds.length < 2) {
        const event = await nextEvent(reader);
        if (event.startsWith("event: notification-")) continue;
        const data = event.split("\n").find((line) => line.startsWith("data: "));
        if (!data) throw new Error("Missing SSE data");
        const parsed = validateConversationEvent(JSON.parse(data.slice(6)));
        if (
          parsed.type === "conversation-event" &&
          (parsed.event.type === "message_start" || parsed.event.type === "message_end")
        ) {
          expect(parsed.messageId).toBeDefined();
          expect(parsed.sessionId).toBe(request.sessionId);
          eventTypes.push(parsed.event.type);
          messageIds.push(parsed.messageId!);
        }
      }
      expect(eventTypes).toEqual(["message_start", "message_end"]);
      expect(messageIds[1]).toBe(messageIds[0]);
      await reader.cancel();
      const reconnect = await handler.app.request("http://127.0.0.1:1234/api/events");
      const nextReader = reconnect.body!.getReader();
      await nextEvent(nextReader);
      const restored = await findState(nextReader, (session) => session.status === "ready");
      expect(restored.entries.some((entry) => entry.id === messageIds[0])).toBe(true);
      expect(JSON.stringify(restored.entries)).toContain("fixture message");
      expect(errors).toEqual([]);
    } finally {
      await handler.close();
    }
  });

  it("admits only one concurrent open and cancels pending startup on shutdown", async () => {
    const { root, cwd, agentDir } = await fixture();
    const sessionDir = join(root, "configured-sessions");
    await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir }));
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    try {
      const events = await handler.app.request("http://127.0.0.1:1234/api/events");
      const reader = events.body!.getReader();
      await nextEvent(reader);
      await nextEvent(reader);
      const open = () =>
        handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ cwd }),
        });
      const responses = await Promise.all([open(), open()]);
      expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([
        202, 409,
      ]);
      const waiting = await findState(reader, (session) => session.inputs.length > 0);
      expect(waiting.inputs[0]?.method).toBe("project-trust");
      expect(dirname(waiting.sessionFile!)).toBe(sessionDir);
      await handler.close();
      expect((await reader.read()).done).toBe(true);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
      expect((await open()).status).toBe(503);
    } finally {
      await handler.close();
    }
  });

  it("uses the project session directory before a declined project trust decision", async () => {
    const { root, cwd, agentDir, marker } = await fixture();
    const sessionDir = join(root, "configured-sessions");
    await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir }));
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    try {
      const reader = (
        await handler.app.request("http://127.0.0.1:1234/api/events")
      ).body!.getReader();
      await nextEvent(reader);
      await nextEvent(reader);
      const post = (path: string, value: unknown) =>
        handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(value),
        });
      expect((await post("open", { cwd })).status).toBe(202);
      const waiting = await findState(reader, (session) => session.inputs.length > 0);
      const request = waiting.inputs[0]!;
      expect(request.method).toBe("project-trust");
      expect(dirname(waiting.sessionFile!)).toBe(sessionDir);
      expect(
        (await post("input", { sessionId: request.sessionId, id: request.id, value: false }))
          .status,
      ).toBe(200);
      const ready = await findState(reader, (session) => session.status === "ready");
      expect(dirname(ready.sessionFile!)).toBe(sessionDir);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBe(false);
      expect(await Bun.file(marker).exists()).toBe(false);
      await reader.cancel();
    } finally {
      await handler.close();
    }
  });

  it("reopens the remembered Pi session and exposes its history on reconnect", async () => {
    const { cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd);
    const messageId = manager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "previous message" }],
      timestamp: 1,
    });
    const sessionFile = manager.getSessionFile();
    if (!sessionFile) throw new Error("Expected a persisted session");
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    try {
      const events = await handler.app.request("http://127.0.0.1:1234/api/events");
      const reader = events.body!.getReader();
      await nextEvent(reader);
      await nextEvent(reader);
      const response = await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd, sessionFile }),
      });
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ sessionId: manager.getSessionId() });
      const ready = await findState(reader, (session) => session.status === "ready");
      expect(ready.entries.some((entry) => entry.id === messageId)).toBe(true);
      expect(JSON.stringify(ready.entries)).toContain("previous message");
      await reader.cancel();

      const reconnect = await handler.app.request("http://127.0.0.1:1234/api/events");
      const nextReader = reconnect.body!.getReader();
      await nextEvent(nextReader);
      const restored = await findState(nextReader, (session) => session.status === "ready");
      expect(restored.sessionId).toBe(manager.getSessionId());
      expect(restored.entries).toEqual(ready.entries);
    } finally {
      await handler.close();
    }
  });

  it("rejects missing or invalid remembered sessions without changing their files", async () => {
    const { cwd, root } = await fixture();
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    const post = (body: string) =>
      handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
    try {
      expect(
        (
          await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
            method: "POST",
            body: "{}",
          })
        ).status,
      ).toBe(415);
      expect((await post("{")).status).toBe(400);
      expect((await post(JSON.stringify({ cwd: "relative" }))).status).toBe(400);
      const sessionFile = join(root, "remembered.jsonl");
      expect((await post(JSON.stringify({ cwd, sessionFile }))).status).toBe(422);
      const header = JSON.stringify({ type: "session", id: "fixture", cwd });
      for (const invalid of [
        "",
        "not a session\n",
        '{"type":"message"}\n',
        `${header}\nnot-json\n`,
        `${header}\n{"type":1}\n`,
      ]) {
        await writeFile(sessionFile, invalid);
        expect((await post(JSON.stringify({ cwd, sessionFile }))).status).toBe(422);
        expect(await readFile(sessionFile, "utf8")).toBe(invalid);
      }
      const wrongCwd = JSON.stringify({ type: "session", id: "fixture", cwd: root });
      await writeFile(sessionFile, wrongCwd);
      expect((await post(JSON.stringify({ cwd, sessionFile }))).status).toBe(422);
      expect(await readFile(sessionFile, "utf8")).toBe(wrongCwd);
    } finally {
      await handler.close();
    }
  });

  it("bridges startup trust and extension input over HTTP and the shared stream", async () => {
    const { cwd, marker } = await fixture();
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `import { writeFileSync } from "node:fs";
       export default (pi) => pi.on("session_start", async (_event, ctx) => {
         const answer = await ctx.ui.input("Startup input");
         writeFileSync(${JSON.stringify(marker)}, answer ?? "canceled");
       });`,
    );
    const errors: Error[] = [];
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      (error) => errors.push(error),
      unusedUpdate,
    );
    const post = (path: string, value: unknown) =>
      handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
      });
    try {
      const events = await handler.app.request("http://127.0.0.1:1234/api/events");
      const reader = events.body!.getReader();
      await nextEvent(reader);
      await nextEvent(reader);
      expect((await post("open", { cwd })).status).toBe(202);
      const waiting = await findState(reader, (session) => session.inputs.length > 0);
      const trust = waiting.inputs[0]!;
      expect(trust.method).toBe("project-trust");
      const reopening = await post("open", { cwd, sessionFile: waiting.sessionFile });
      expect(reopening.status).toBe(202);
      expect(await reopening.json()).toEqual({ sessionId: trust.sessionId });
      await reader.cancel();

      const reconnect = await handler.app.request("http://127.0.0.1:1234/api/events");
      const nextReader = reconnect.body!.getReader();
      await nextEvent(nextReader);
      const restored = await findState(nextReader, (session) => session.inputs.length > 0);
      expect(restored.inputs[0]).toEqual(trust);
      expect((await post("input", { ...trust, value: true })).status).toBe(400);
      expect(
        (await post("input", { sessionId: trust.sessionId, id: trust.id, value: true })).status,
      ).toBe(200);
      expect(
        (await post("input", { sessionId: trust.sessionId, id: trust.id, value: true })).status,
      ).toBe(409);
      const input = (await findState(nextReader, (session) => session.inputs.length > 0))
        .inputs[0]!;
      expect(input.method).toBe("input");
      expect(
        (
          await post("input", {
            sessionId: input.sessionId,
            id: input.id,
            value: "fixture answer",
          })
        ).status,
      ).toBe(200);
      const ready = await findState(nextReader, (session) => session.status === "ready");
      expect(ready.sessionId).toBe(trust.sessionId);
      expect(await readFile(marker, "utf8")).toBe("fixture answer");
      expect(errors).toEqual([]);
    } finally {
      await handler.close();
    }
  });

  it("validates input responses and rejects requests that are no longer pending", async () => {
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    const post = (body: string, origin = "http://127.0.0.1:1234") =>
      handler.app.request("http://127.0.0.1:1234/api/conversation/input", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body,
      });
    const valid = '{"sessionId":"session","id":"request","value":true}';
    expect((await post(valid, "http://attacker.example")).status).toBe(403);
    expect(
      (
        await handler.app.request("http://127.0.0.1:1234/api/conversation/input", {
          method: "POST",
          body: valid,
        })
      ).status,
    ).toBe(415);
    expect((await post("{")).status).toBe(400);
    expect((await post('{"sessionId":"session","id":"request","value":1}')).status).toBe(400);
    expect((await post(valid)).status).toBe(409);
    await handler.close();
    expect((await post(valid)).status).toBe(503);
  });

  it("sends conversation state on the same stream and restores it after reconnect", async () => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "sessions"));
    manager.appendMessage({ role: "user", content: "Existing history", timestamp: 1 });
    const start = spyOn(piSession, "startPiSession").mockRejectedValueOnce(
      new Error("Fixture startup failed"),
    );
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    try {
      const response = await handler.app.request("http://127.0.0.1:1234/api/events");
      const reader = response.body!.getReader();
      expect(await nextEvent(reader)).toContain("event: foundation-state");
      expect(await nextEvent(reader)).toContain('"session":null');

      const opened = await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
      });
      expect(opened.status).toBe(202);
      await findState(reader, (session) => session.status === "starting");
      await findState(reader, (session) => session.status === "failed");
      await reader.cancel();

      const reconnected = await handler.app.request("http://127.0.0.1:1234/api/events");
      const nextReader = reconnected.body!.getReader();
      expect(await nextEvent(nextReader)).toContain("event: foundation-state");
      expect(await nextEvent(nextReader)).toContain('"status":"failed"');
      await nextReader.cancel();
    } finally {
      await handler.close();
      start.mockRestore();
    }
  });

  it("sends a current snapshot, ordered updates and a fresh snapshot after reconnect", async () => {
    let state: FoundationStateEvent = {
      type: "foundation-state",
      appVersion: "0.1.0",
      settings: structuredClone(defaultSettings),
    };
    const errors: Error[] = [];
    const handler = createFoundationHandler(
      () => state,
      () => "http://127.0.0.1:1234",
      (error) => errors.push(error),
      async (debug) => {
        state = { ...state, settings: { ...state.settings, logging: { debug } } };
        return { settings: state.settings, nativeLogLevel: "sent" };
      },
    );
    const response = await handler.app.request("http://127.0.0.1:1234/api/events");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    expect(await nextEvent(reader)).toContain('"debug":false');
    expect(await nextEvent(reader)).toContain('"session":null');

    expect((await postDebug(handler, '{"debug":true}')).status).toBe(200);
    expect((await postDebug(handler, '{"debug":false}')).status).toBe(200);
    expect(await nextEvent(reader)).toContain('"debug":true');
    expect(await nextEvent(reader)).toContain('"debug":false');
    await reader.cancel();

    expect((await postDebug(handler, '{"debug":true}')).status).toBe(200);
    const reconnected = await handler.app.request("http://127.0.0.1:1234/api/events");
    const nextReader = reconnected.body!.getReader();
    expect(await nextEvent(nextReader)).toContain('"debug":true');
    expect(await nextEvent(nextReader)).toContain('"session":null');
    await handler.close();
    expect((await nextReader.read()).done).toBe(true);
    expect(errors).toEqual([]);
    expect((await handler.app.request("http://127.0.0.1:1234/api/events")).status).toBe(503);
  });

  it("rejects unrelated origins while accepting the served origin", async () => {
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      unusedUpdate,
    );
    const rejected = await handler.app.request("http://127.0.0.1:1234/api/events", {
      headers: { origin: "http://127.0.0.1:4321" },
    });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({
      error: { code: "origin-denied", message: "Origin not allowed" },
    });
    const spoofed = await handler.app.request("http://attacker.example:1234/api/events", {
      headers: { origin: "http://attacker.example:1234" },
    });
    expect(spoofed.status).toBe(403);
    const accepted = await handler.app.request("http://127.0.0.1:1234/api/events", {
      headers: { origin: "http://127.0.0.1:1234" },
    });
    expect(accepted.status).toBe(200);
    await handler.close();
  });

  it("reports state errors after a stream starts without exposing details", async () => {
    const errors: Error[] = [];
    const handler = createFoundationHandler(
      () => {
        throw new Error("private diagnostic");
      },
      () => "http://127.0.0.1:1234",
      (error) => errors.push(error),
      unusedUpdate,
    );
    const response = await handler.app.request("http://127.0.0.1:1234/api/events");
    const reader = response.body!.getReader();
    const event = await nextEvent(reader);
    expect(event).toContain("event: error");
    expect(event).not.toContain("private diagnostic");
    expect(errors.map((error) => error.message)).toEqual(["private diagnostic"]);
    await handler.close();
  });

  it("disconnects only a lagging subscriber and leaves the other stream available", async () => {
    const errors: Error[] = [];
    let settings = structuredClone(defaultSettings);
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings }),
      () => "http://127.0.0.1:1234",
      (error) => errors.push(error),
      async (debug) => {
        settings = { ...settings, logging: { debug } };
        return { settings, nativeLogLevel: "sent" };
      },
    );
    const slow = await handler.app.request("http://127.0.0.1:1234/api/events");
    const active = await handler.app.request("http://127.0.0.1:1234/api/events");
    const reader = active.body!.getReader();
    await nextEvent(reader);
    await nextEvent(reader);
    for (let index = 0; index < 40; index++) {
      expect((await postDebug(handler, '{"debug":true}')).status).toBe(200);
      expect(await nextEvent(reader)).toContain('"type":"foundation-state"');
    }
    expect(errors.map((error) => error.message)).toEqual([
      "Foundation event subscriber fell behind",
    ]);
    expect((await postDebug(handler, '{"debug":false}')).status).toBe(200);
    expect(await nextEvent(reader)).toContain('"type":"foundation-state"');
    await handler.close();
    await slow.body!.cancel();
  });

  it("validates and applies debug actions without accepting unrelated origins", async () => {
    let calls = 0;
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      () => {},
      async (debug) => {
        calls++;
        return {
          settings: { ...defaultSettings, logging: { debug } },
          nativeLogLevel: "failed" as const,
        };
      },
    );
    expect((await postDebug(handler, '{"debug":true}', "http://attacker.example")).status).toBe(
      403,
    );
    expect((await postDebug(handler, '{"debug":"true"}')).status).toBe(400);
    expect((await postDebug(handler, '{"debug":true,"extra":1}')).status).toBe(400);
    expect((await postDebug(handler, "{")).status).toBe(400);
    expect(calls).toBe(0);
    const response = await postDebug(handler, '{"debug":true}');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      settings: { ...defaultSettings, logging: { debug: true } },
      nativeLogLevel: "failed",
    });
    expect(calls).toBe(1);
    await handler.close();
  });
});
