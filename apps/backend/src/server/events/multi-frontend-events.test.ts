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
import { eventReader } from "../../test-support/streams";
import { waitFor } from "../../test-support/wait";
import { createController } from "../connection/controller";
import { createRemoteApi } from "../connection/remote-api";
import { createFoundationHandler } from "../foundation";
import { createConversationViews } from "./conversation-views";

afterEach(cleanupFixtures);

async function next(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  const text = await eventReader(reader)();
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
function expectBackgroundOnly(data: string, ids: string[]) {
  const snapshot = validateConversationEvent(JSON.parse(data));
  if (snapshot.type !== "conversation-state") throw new Error("Missing conversation state");
  expect(snapshot.session).toBeNull();
  expect(snapshot.background?.map((session) => session.sessionId).sort()).toEqual(ids.sort());
}
async function untilReady(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
  expected: string,
  allowed: string,
  previous?: string,
  selectionId?: string,
) {
  let changed = false;
  let acknowledged = false;
  while (true) {
    const event = await next(reader);
    if (event.name !== "conversation-state") continue;
    const state = validateConversationEvent(JSON.parse(event.data));
    if (state.type !== "conversation-state") throw new Error("Invalid conversation event");
    if (selectionId && state.selectionId === selectionId) acknowledged = true;
    if (state.session) {
      if (state.session.sessionId === allowed) changed = true;
      else expect(!changed && state.session.sessionId === previous).toBe(true);
    }
    if (state.session?.sessionId === expected && state.session.status === "ready") {
      if (selectionId) expect(acknowledged).toBe(true);
      return;
    }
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
  const open = (controller: string, manager: SessionManager, selectionId?: string) =>
    handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": controller },
      body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile(), selectionId }),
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
    expect((await open("client-b", second, "switch-b")).status).toBe(202);
    const secondId = second.getSessionId();
    await untilReady(readerB, secondId, secondId, first.getSessionId(), "switch-b");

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
    const otherWarning = {
      ...historyNotice,
      sessionId: second.getSessionId(),
      level: "warning" as const,
    };
    expect(views.project(subscriber, otherWarning)).toEqual(otherWarning);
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
    expectBackgroundOnly(freshState.data, [first.getSessionId(), second.getSessionId()]);
    await fresh.cancel();
    const missing = (
      await handler.app.request(
        "http://127.0.0.1:1234/api/events?controller=client-e&session=missing",
      )
    ).body!.getReader();
    expect((await next(missing)).name).toBe("foundation-state");
    const empty = await next(missing);
    expectBackgroundOnly(empty.data, [first.getSessionId(), second.getSessionId()]);
    await missing.cancel();
    await readerB.cancel();
  } finally {
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("keeps real remote connections independent across a release and reconnect", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "Existing history", timestamp: 1 });
  const otherManager = SessionManager.create(cwd, join(root, "sessions"));
  otherManager.appendMessage({ role: "user", content: "Other history", timestamp: 2 });
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const firstProvider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  const secondProvider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  const firstReply = "First response. ".repeat(10);
  const secondReply = "Second response. ".repeat(10);
  const sharedReply = "Both frontends see this response.";
  // Holding both first responses keeps the two conversations streaming at the same time.
  const release = Promise.withResolvers<void>();
  const held = (reply: string) => async () => {
    await release.promise;
    return fauxAssistantMessage(reply);
  };
  firstProvider.setResponses([held(firstReply), fauxAssistantMessage(sharedReply)]);
  secondProvider.setResponses([held(secondReply)]);
  const runtimes = new Map<string, AgentSession>();
  const startSession = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await startSession(options);
    if (result) {
      const id = options.sessionManager.getSessionId();
      runtimes.set(id, result.session);
      result.session.agent.streamFunction =
        id === manager.getSessionId()
          ? firstProvider.provider.streamSimple
          : secondProvider.provider.streamSimple;
    }
    return result;
  });
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const controller = createController((id) => handler.forgetRemoteView(id));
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
    (id) => controller.owns(id, performance.now()),
  );
  const app = createRemoteApi(handler.app, controller);
  async function acquire() {
    const response = await app.request("/api/controller", { method: "POST" });
    expect(response.status).toBe(200);
    return ((await response.json()) as { id: string }).id;
  }
  try {
    const first = await acquire();
    const reader = (await app.request(`/api/events?controller=${first}`)).body!.getReader();
    const headers = { "content-type": "application/json", "x-goldfinch-controller": first };
    expect(
      (
        await app.request("/api/conversation/open", {
          method: "POST",
          headers,
          body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
        })
      ).status,
    ).toBe(202);
    await untilReady(reader, manager.getSessionId(), manager.getSessionId());
    const second = await acquire();
    const secondReader = (await app.request(`/api/events?controller=${second}`)).body!.getReader();
    const secondHeaders = { "content-type": "application/json", "x-goldfinch-controller": second };
    expect(
      (
        await app.request("/api/conversation/open", {
          method: "POST",
          headers: secondHeaders,
          body: JSON.stringify({ cwd, sessionFile: otherManager.getSessionFile() }),
        })
      ).status,
    ).toBe(202);
    await untilReady(
      secondReader,
      otherManager.getSessionId(),
      otherManager.getSessionId(),
      manager.getSessionId(),
    );
    const firstSelection = await app.request("/api/conversation/selection", { headers });
    const secondSelection = await app.request("/api/conversation/selection", {
      headers: secondHeaders,
    });
    expect(await firstSelection.json()).toMatchObject({
      selection: { cwd, sessionFile: manager.getSessionFile(), draft: "" },
    });
    expect(await secondSelection.json()).toMatchObject({
      selection: { cwd, sessionFile: otherManager.getSessionFile() },
    });
    const target = {
      scope: "project",
      project: { kind: "selected", sessionId: manager.getSessionId() },
    };
    const loadSettings = { action: "load", target, field: "images.blockImages" };
    const loaded = await app.request("/api/settings/pi-settings", {
      method: "POST",
      headers,
      body: JSON.stringify(loadSettings),
    });
    expect(loaded.status).toBe(200);
    const settings = validatePiSettingsState(await loaded.json());
    const savedSettings = await app.request("/api/settings/pi-settings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...loadSettings,
        action: "save",
        revisions: settings.revisions,
        projectTrust: settings.projectTrust,
        value: true,
      }),
    });
    expect(await savedSettings.json()).toMatchObject({ status: "saved", application: "applied" });
    expect(runtimes.get(manager.getSessionId())?.settingsManager.getBlockImages()).toBe(true);
    expect(
      (
        await app.request("/api/settings/pi-settings", {
          method: "POST",
          headers: secondHeaders,
          body: JSON.stringify(loadSettings),
        })
      ).status,
    ).toBe(409);
    const send = (target: string, sessionId: string) =>
      app.request("/api/conversation/prompt", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goldfinch-controller": target },
        body: JSON.stringify({ sessionId, text: `Prompt for ${sessionId}` }),
      });
    const responses = await Promise.all([
      send(first, manager.getSessionId()),
      send(second, otherManager.getSessionId()),
    ]);
    expect(responses.map((response) => response.status)).toEqual([202, 202]);
    const streams = Promise.all([
      throughSettlement(reader, manager.getSessionId()),
      throughSettlement(secondReader, otherManager.getSessionId()),
    ]);
    await waitFor(
      () =>
        runtimes.get(manager.getSessionId())?.isStreaming &&
        runtimes.get(otherManager.getSessionId())?.isStreaming,
      "both conversations to stream concurrently",
    );
    release.resolve();
    const [firstEvents, secondEvents] = await streams;
    expect(JSON.stringify(firstEvents)).toContain(firstReply);
    expect(JSON.stringify(firstEvents)).not.toContain(secondReply);
    expect(JSON.stringify(secondEvents)).toContain(secondReply);
    expect(JSON.stringify(secondEvents)).not.toContain(firstReply);
    expect(firstProvider.state.callCount).toBe(1);
    expect(secondProvider.state.callCount).toBe(1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(
      (
        await app.request("/api/conversation/thinking", {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionId: manager.getSessionId(), level: "high" }),
        })
      ).status,
    ).toBe(200);
    while (true) {
      const event = await next(reader);
      if (event.name !== "conversation-state") continue;
      const state = validateConversationEvent(JSON.parse(event.data));
      if (state.type !== "conversation-state" || !state.session)
        throw new Error("Missing first client's selected session");
      expect(state.session.sessionId).toBe(manager.getSessionId());
      if (state.session.thinkingLevel === "high") break;
    }

    expect(
      (
        await app.request("/api/conversation/open", {
          method: "POST",
          headers: secondHeaders,
          body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
        })
      ).status,
    ).toBe(202);
    await untilReady(
      secondReader,
      manager.getSessionId(),
      manager.getSessionId(),
      otherManager.getSessionId(),
    );
    expect((await send(second, manager.getSessionId())).status).toBe(202);
    const [sharedFirst, sharedSecond] = await Promise.all([
      throughSettlement(reader, manager.getSessionId()),
      throughSettlement(secondReader, manager.getSessionId()),
    ]);
    expect(JSON.stringify(sharedFirst)).toContain(sharedReply);
    expect(JSON.stringify(sharedSecond)).toContain(sharedReply);
    expect(firstProvider.state.callCount).toBe(2);
    expect(start).toHaveBeenCalledTimes(2);

    expect((await app.request("/api/controller/release", { method: "POST", headers })).status).toBe(
      200,
    );
    expect((await app.request(`/api/events?controller=${first}`)).status).toBe(409);
    await reader.cancel();
    expect(
      (await app.request("/api/controller/heartbeat", { method: "POST", headers: secondHeaders }))
        .status,
    ).toBe(200);
    const reconnected = await acquire();
    const resumed = (
      await app.request(`/api/events?controller=${reconnected}&session=${manager.getSessionId()}`)
    ).body!.getReader();
    await untilReady(resumed, manager.getSessionId(), manager.getSessionId());
    const missingClient = await acquire();
    const missing = (
      await app.request(`/api/events?controller=${missingClient}&session=missing`)
    ).body!.getReader();
    const missingSelection = await app.request("/api/conversation/selection", {
      headers: { "x-goldfinch-controller": missingClient },
    });
    expect(await missingSelection.json()).toEqual({ selection: null });
    await missing.cancel();
    expect(errors).toEqual([]);
    await resumed.cancel();
    await secondReader.cancel();
  } finally {
    release.resolve();
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("preserves a failed startup selection and its reconnect snapshot", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "Existing history", timestamp: 1 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  other.appendMessage({ role: "user", content: "Other history", timestamp: 2 });
  const start = spyOn(piSession, "startPiSession").mockRejectedValueOnce(
    new Error("Fixture startup failed"),
  );
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => ({ remote: true }),
    () => {},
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
    () => true,
  );
  try {
    const reader = (
      await handler.app.request("http://127.0.0.1:1234/api/events?controller=first")
    ).body!.getReader();
    expect(
      (
        await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
          method: "POST",
          headers: { "content-type": "application/json", "x-goldfinch-controller": "first" },
          body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
        })
      ).status,
    ).toBe(202);
    while (true) {
      const event = await next(reader);
      if (event.name !== "conversation-state") continue;
      const state = validateConversationEvent(JSON.parse(event.data));
      if (state.type === "conversation-state" && state.session?.status === "failed") break;
    }
    const selection = await handler.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
      { headers: { "x-goldfinch-controller": "first" } },
    );
    expect(await selection.json()).toMatchObject({
      selection: { cwd, sessionFile: manager.getSessionFile() },
    });
    const resumed = (
      await handler.app.request(
        `http://127.0.0.1:1234/api/events?controller=second&session=${manager.getSessionId()}`,
      )
    ).body!.getReader();
    await next(resumed);
    const state = validateConversationEvent(JSON.parse((await next(resumed)).data));
    expect(state).toMatchObject({
      session: { sessionId: manager.getSessionId(), status: "failed" },
    });
    expect(
      (
        await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
          method: "POST",
          headers: { "content-type": "application/json", "x-goldfinch-controller": "second" },
          body: JSON.stringify({ cwd, sessionFile: other.getSessionFile() }),
        })
      ).status,
    ).toBe(202);
    await untilReady(resumed, other.getSessionId(), other.getSessionId(), manager.getSessionId());
    const firstView = await handler.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
      { headers: { "x-goldfinch-controller": "first" } },
    );
    expect(await firstView.json()).toMatchObject({
      selection: { cwd, sessionFile: manager.getSessionFile() },
    });
    expect(handler.conversation.snapshot(manager.getSessionId()).session).toMatchObject({
      sessionId: manager.getSessionId(),
      status: "failed",
    });
    expect(
      (
        await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
          method: "POST",
          headers: { "content-type": "application/json", "x-goldfinch-controller": "first" },
          body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
        })
      ).status,
    ).toBe(202);
    await untilReady(reader, manager.getSessionId(), manager.getSessionId());
    const secondView = await handler.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
      { headers: { "x-goldfinch-controller": "second" } },
    );
    expect(await secondView.json()).toMatchObject({
      selection: { cwd, sessionFile: other.getSessionFile() },
    });
    await resumed.cancel();
    await reader.cancel();
  } finally {
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
});
