import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent, validatePiSettingsState } from "contracts";
import { cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import * as piSession from "../../pi/sessions/session";
import { createController } from "../connection/controller";
import { createRemoteApi } from "../connection/remote-api";
import { createFoundationHandler } from "../foundation";
import { createConversationViews } from "./conversation-views";

afterEach(cleanupFixtures);

const decoder = new TextDecoder();
async function next(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  const result = await reader.read();
  if (result.done) throw new Error("Event stream ended");
  const text = decoder.decode(result.value);
  const name = text
    .split("\n")
    .find((line) => line.startsWith("event: "))
    ?.slice(7);
  const data = text
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice(6);
  if (!name || !data) throw new Error("Invalid event");
  return { name, data };
}
async function untilReady(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
  expected: string,
  allowed: string,
  previous?: string,
) {
  let changed = false;
  while (true) {
    const event = await next(reader);
    if (event.name !== "conversation-state") continue;
    const state = validateConversationEvent(JSON.parse(event.data));
    if (state.type !== "conversation-state") throw new Error("Invalid conversation event");
    if (state.session) {
      if (state.session.sessionId === allowed) changed = true;
      else expect(!changed && state.session.sessionId === previous).toBe(true);
    }
    if (state.session?.sessionId === expected && state.session.status === "ready") return;
  }
}

async function throughSettlement(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
  sessionId: string,
) {
  const events: ReturnType<typeof validateConversationEvent>[] = [];
  while (true) {
    const event = await next(reader);
    if (event.name !== "conversation-event") continue;
    const parsed = validateConversationEvent(JSON.parse(event.data));
    if (parsed.type !== "conversation-event") continue;
    events.push(parsed);
    if (parsed.sessionId === sessionId && parsed.event.type === "agent_settled") return events;
  }
}

it("keeps each frontend's conversation snapshots on its own selection", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "sessions"));
  first.appendMessage({ role: "user", content: "First session", timestamp: 1 });
  const second = SessionManager.create(cwd, join(root, "sessions"));
  second.appendMessage({ role: "user", content: "Second session", timestamp: 2 });
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("A response only for the second session.")]);
  const startSession = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await startSession(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const active = new Set(["client-a", "client-b", "client-c", "client-d", "client-e", "client-f"]);
  let revoke = false;
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => ({ remote: true }),
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
    undefined,
    undefined,
    undefined,
    undefined,
    (id) => {
      if (id === "client-a" && revoke) active.delete("client-c");
      return active.has(id);
    },
  );
  const open = (controller: string, manager: SessionManager) =>
    handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": controller },
      body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
    });
  try {
    const readerA = (
      await handler.app.request("http://127.0.0.1:1234/api/events?controller=client-a")
    ).body!.getReader();
    const readerB = (
      await handler.app.request("http://127.0.0.1:1234/api/events?controller=client-b")
    ).body!.getReader();
    revoke = true;
    const shared = await Promise.all([
      open("client-a", first),
      open("client-b", first),
      open("client-c", second),
    ]);
    expect(shared.map((response) => response.status)).toEqual([202, 202, 409]);
    revoke = false;
    await untilReady(readerA, first.getSessionId(), first.getSessionId());
    await untilReady(readerB, first.getSessionId(), first.getSessionId());
    expect(start).toHaveBeenCalledTimes(1);
    expect((await open("client-b", second)).status).toBe(202);
    await untilReady(readerB, second.getSessionId(), second.getSessionId(), first.getSessionId());

    const response = await handler.app.request("http://127.0.0.1:1234/api/conversation/prompt", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": "client-b" },
      body: JSON.stringify({ sessionId: second.getSessionId(), text: "Second session prompt" }),
    });
    expect(response.status).toBe(202);
    const [backgroundEvents, selectedEvents] = await Promise.all([
      throughSettlement(readerA, second.getSessionId()),
      throughSettlement(readerB, second.getSessionId()),
    ]);
    expect(
      backgroundEvents.map((event) => event.type === "conversation-event" && event.event.type),
    ).toEqual(["agent_start", "agent_settled"]);
    expect(JSON.stringify(selectedEvents)).toContain("A response only for the second session.");
    expect(JSON.stringify(backgroundEvents)).not.toContain("Second session prompt");

    const views = createConversationViews(handler.conversation, new Set());
    const subscriber = {
      controller: "client-a",
      discovery: false,
      enqueue: () => {},
      finishWith: () => {},
      stop: () => {},
      finished: Promise.resolve(),
    };
    views.select("client-a", first.getSessionId());
    views.select("client-b", first.getSessionId());
    const historyNotice = {
      type: "conversation-notice" as const,
      sessionId: first.getSessionId(),
      message: "Conversation history changed.",
      level: "info" as const,
    };
    expect(views.project(subscriber, historyNotice)).toEqual(historyNotice);
    expect(views.project({ ...subscriber, controller: "client-b" }, historyNotice)).toEqual(
      historyNotice,
    );
    expect(views.project({ ...subscriber, controller: "client-c" }, historyNotice)).toBeUndefined();
    const toolError = {
      type: "conversation-event" as const,
      sessionId: second.getSessionId(),
      event: { type: "tool_execution_end", toolName: "read", isError: true, result: "private" },
    };
    const expectedToolError = {
      type: "conversation-event" as const,
      sessionId: second.getSessionId(),
      event: { type: "tool_execution_end", toolName: "read", isError: true },
    };
    expect(views.project(subscriber, toolError)).toEqual(expectedToolError);

    handler.conversation.selectThinking({ sessionId: first.getSessionId(), level: "high" });
    while (true) {
      const event = await next(readerA);
      if (event.name !== "conversation-state") continue;
      const state = validateConversationEvent(JSON.parse(event.data));
      if (state.type !== "conversation-state" || !state.session)
        throw new Error("Missing selected conversation");
      expect(state.session.sessionId).toBe(first.getSessionId());
      if (state.session.thinkingLevel === "high") break;
    }
    expect(errors).toEqual([]);
    await readerA.cancel();
    handler.forgetRemoteView("client-a");
    const resumed = (
      await handler.app.request(
        `http://127.0.0.1:1234/api/events?controller=client-f&session=${first.getSessionId()}`,
      )
    ).body!.getReader();
    await untilReady(resumed, first.getSessionId(), first.getSessionId());
    await resumed.cancel();
    const fresh = (
      await handler.app.request("http://127.0.0.1:1234/api/events?controller=client-d")
    ).body!.getReader();
    expect((await next(fresh)).name).toBe("foundation-state");
    const freshState = await next(fresh);
    expect(validateConversationEvent(JSON.parse(freshState.data))).toEqual({
      type: "conversation-state",
      session: null,
    });
    await fresh.cancel();
    const missing = (
      await handler.app.request(
        "http://127.0.0.1:1234/api/events?controller=client-e&session=missing",
      )
    ).body!.getReader();
    expect((await next(missing)).name).toBe("foundation-state");
    const empty = await next(missing);
    expect(validateConversationEvent(JSON.parse(empty.data))).toEqual({
      type: "conversation-state",
      session: null,
    });
    await missing.cancel();
    await readerB.cancel();
  } finally {
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
}, 10_000);

