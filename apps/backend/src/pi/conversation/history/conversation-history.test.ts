import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { validateHistoryNavigationResult, validateSessionHistory } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("offers only user messages with text as fork targets", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const text = manager.appendMessage({ role: "user", content: "Text", timestamp: 1 });
  const image = manager.appendMessage({
    role: "user",
    content: [{ type: "image", data: "fixture", mimeType: "image/png" }],
    timestamp: 2,
  });
  const setting = manager.appendThinkingLevelChange("high");
  const shell = manager.appendMessage({
    role: "bashExecution",
    command: "git status",
    output: "",
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: 3,
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const history = validateSessionHistory(conversation.history(manager.getSessionId()));
    expect(history.entries.find((entry) => entry.id === shell)?.label).toBe("Shell: git status");
    expect(history.entries.find((entry) => entry.id === text)?.forkable).toBe(true);
    expect(history.entries.find((entry) => entry.id === image)?.forkable).toBeUndefined();
    expect(history.entries.find((entry) => entry.id === setting)?.forkable).toBeUndefined();
  } finally {
    await conversation.close();
  }
});

it("reads retained history without changing another conversation and rejects unknown sessions", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({
    role: "user",
    content: [
      { type: "text", text: "First" },
      { type: "image", data: "private-image", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });

  const second = manager.appendMessage({
    role: "user",
    content: "Original",
    timestamp: Date.now(),
  });
  manager.branch(first);
  const branch = manager.appendThinkingLevelChange("high");
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const request = (body: unknown) =>
    app.request("/history", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const response = await request({ sessionId: manager.getSessionId() });
    expect(response.status).toBe(200);
    const history = validateSessionHistory(await response.json());
    expect(history.leafId).toBe(branch);
    expect(history.latestUserMessageId).toBe(first);
    expect(history.entries).toEqual([
      {
        id: first,
        parentId: null,
        label: "user: First [Image]",
        restoresText: true,
        forkable: true,
        searchText: "user First",
        filters: ["default", "no-tools", "user-only", "all"],
      },
      {
        id: second,
        parentId: first,
        label: "user: Original",
        restoresText: true,
        forkable: true,
        searchText: "user Original",
        filters: ["default", "no-tools", "user-only", "all"],
      },
      {
        id: branch,
        parentId: first,
        label: "Thinking: high",
        restoresText: false,
        searchText: "thinking high",
        filters: ["all"],
      },
    ]);
    expect(JSON.stringify(history)).not.toContain("private-image");
    expect(manager.getLeafId()).toBe(branch);
    manager.resetLeaf();
    const resetHistory = validateSessionHistory(
      await (await request({ sessionId: manager.getSessionId() })).json(),
    );
    expect(resetHistory.leafId).toBeNull();
    expect(resetHistory.latestUserMessageId).toBeNull();
    const other = SessionManager.inMemory(cwd);
    expect(await conversation.open(other)).toBe(true);
    const otherLeaf = other.getLeafId();
    const retainedResponse = await request({ sessionId: manager.getSessionId() });
    expect(retainedResponse.status).toBe(200);
    expect(validateSessionHistory(await retainedResponse.json()).entries).toEqual(history.entries);
    expect(
      await conversation.stopHistory({
        sessionId: manager.getSessionId(),
        targetId: first,
        expectedLeafId: null,
      }),
    ).toEqual({ ok: true, stopped: false });
    expect(
      await conversation.navigateHistory({
        sessionId: manager.getSessionId(),
        targetId: branch,
        expectedLeafId: null,
      }),
    ).toMatchObject({ sessionId: manager.getSessionId(), status: "navigated", leafId: branch });
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    expect(other.getLeafId()).toBe(otherLeaf);
    expect((await request({ sessionId: "unknown-session" })).status).toBe(409);
    await rejects(
      conversation.stopHistory({
        sessionId: "unknown-session",
        targetId: first,
        expectedLeafId: null,
      }),
      /selected/i,
    );
    expect((await request({ sessionId: "" })).status).toBe(400);
  } finally {
    await conversation.close();
  }
});

it("navigates through Pi hooks, reports the actual leaf, and rejects stale targets", async () => {
  const { cwd, agentDir, manager } = await fixture();
  await writeFile(
    join(cwd, ".pi", "extensions", "history.js"),
    'export default (pi) => pi.on("session_tree", () => pi.appendEntry("history-test", {}));',
  );
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxAssistantMessage } = await loadFaux();
  const first = manager.appendMessage({ role: "user", content: "Original text", timestamp: 1 });
  const assistant = manager.appendMessage(fauxAssistantMessage("Original response"));
  const events: unknown[] = [];
  const conversation = createConversation(
    (event) => events.push(event),
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const request = (body: unknown) =>
    app.request("/history/navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const sessionId = manager.getSessionId();
    const leaf = manager.getLeafId()!;
    const currentResponse = await request({ sessionId, targetId: leaf, expectedLeafId: leaf });
    expect(await currentResponse.json()).toEqual({ sessionId, status: "current", leafId: leaf });
    expect((await request({ sessionId, targetId: first, expectedLeafId: null })).status).toBe(409);
    expect((await request({ sessionId, targetId: "missing", expectedLeafId: leaf })).status).toBe(
      409,
    );
    expect(manager.getLeafId()).toBe(leaf);
    const response = await request({ sessionId, targetId: first, expectedLeafId: leaf });
    expect(response.status).toBe(200);
    const result = validateHistoryNavigationResult(await response.json());
    expect(result).toEqual({
      sessionId,
      status: "navigated",
      leafId: manager.getLeafId(),
      editorText: "Original text",
    });
    expect(result.leafId).not.toBeNull();
    expect(events).toContainEqual({
      type: "conversation-notice",
      sessionId,
      message: "Conversation history changed.",
      level: "info",
    });
    expect(manager.getLeafEntry()).toMatchObject({ type: "custom", customType: "history-test" });
    expect(manager.getEntry(assistant)).toBeDefined();
    const snapshot = conversation.snapshot().session;
    expect(snapshot?.transcriptWindow?.anchor ?? null).toBe(result.leafId);
    expect(snapshot?.entries).not.toContainEqual(
      expect.objectContaining({ entry: expect.objectContaining({ type: "custom" }) }),
    );
    expect(conversation.history(sessionId).entries).toContainEqual(
      expect.objectContaining({ id: result.leafId, label: "Extension entry: history-test" }),
    );
    expect(events.length).toBeGreaterThan(0);
    expect((await request({ sessionId, targetId: first })).status).toBe(400);
  } finally {
    await conversation.close();
  }
});

it("reports an extension cancellation without changing history", async () => {
  const { cwd, agentDir, manager } = await fixture();
  await writeFile(
    join(cwd, ".pi", "extensions", "history.js"),
    'export default (pi) => pi.on("session_before_tree", () => ({ cancel: true }));',
  );
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const leaf = manager.appendThinkingLevelChange("high");
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const sessionId = manager.getSessionId();
    expect(
      await conversation.navigateHistory({ sessionId, targetId: first, expectedLeafId: leaf }),
    ).toEqual({ sessionId, status: "cancelled", leafId: leaf });
    expect(manager.getLeafId()).toBe(leaf);
  } finally {
    await conversation.close();
  }
});

it("passes summary instructions to Pi and preserves the abandoned branch", async () => {
  const { cwd, agentDir, manager } = await fixture();
  await writeFile(
    join(cwd, ".pi", "extensions", "history.js"),
    `export default (pi) => pi.on("session_before_tree", (event) => ({
      summary: { summary: event.preparation.customInstructions }
    }));`,
  );
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const second = manager.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  try {
    expect(await conversation.open(manager)).toBe(true);
    const response = await app.request("/history/navigate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: manager.getSessionId(),
        targetId: first,
        expectedLeafId: manager.getLeafId(),
        summarize: true,
        customInstructions: "Retain the decision",
      }),
    });
    expect(response.status).toBe(200);
    const result = validateHistoryNavigationResult(await response.json());
    expect(result).toMatchObject({ status: "navigated", editorText: "First" });
    expect(manager.getLeafEntry()).toMatchObject({
      type: "branch_summary",
      summary: "Retain the decision",
    });
    expect(manager.getEntry(second)).toBeDefined();
  } finally {
    await conversation.close();
  }
});

it("cancels a model-generated branch summary without changing the active leaf", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  manager.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to cancel while summarizing")]);
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    if (result) {
      result.session.agent.streamFunction = (...args) => {
        markStarted();
        return provider.provider.streamSimple(...args);
      };
    }
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const cancel = (sessionId: string) =>
    app.request("/history/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const sessionId = manager.getSessionId();
    const leaf = manager.getLeafId();
    const navigation = conversation.navigateHistory({
      sessionId,
      targetId: first,
      expectedLeafId: leaf,
      summarize: true,
    });
    await started;
    expect((await cancel(sessionId)).status).toBe(200);
    expect(await navigation).toMatchObject({ status: "aborted", leafId: leaf });
    expect(manager.getLeafId()).toBe(leaf);
    expect((await cancel(sessionId)).status).toBe(409);
  } finally {
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("reopens the last persisted branch after a non-persisted tree navigation", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "history-sessions"));
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const second = manager.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const persistedLeaf = manager.getLeafId();
    const result = await conversation.navigateHistory({
      sessionId: manager.getSessionId(),
      targetId: first,
      expectedLeafId: persistedLeaf,
    });
    expect(result).toMatchObject({ status: "navigated", leafId: null, editorText: "First" });
    await conversation.close();
    const reopened = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
    expect(reopened.getLeafId()).toBe(persistedLeaf);
    expect(reopened.getEntry(first)).toBeDefined();
    expect(reopened.getEntry(second)).toBeDefined();
  } finally {
    await conversation.close();
  }
});

it("keeps a pending navigation on its session and blocks conflicting work", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const leaf = manager.appendThinkingLevelChange("high");
  let runtime: AgentSession | undefined;
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    if (result && !runtime) runtime = result.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  try {
    expect(await conversation.open(manager)).toBe(true);
    const navigate = runtime!.navigateTree.bind(runtime);
    spyOn(runtime!, "navigateTree").mockImplementation(async (target, options) => {
      await gate;
      return navigate(target, options);
    });
    const sessionId = manager.getSessionId();
    const pending = conversation.navigateHistory({
      sessionId,
      targetId: first,
      expectedLeafId: leaf,
    });
    expect(conversation.snapshot().session?.canSend).toBe(false);
    expect(() => conversation.prompt(sessionId, "new work")).toThrow(/busy/i);
    expect(() => conversation.selectThinking({ sessionId, level: "low" })).toThrow(/navigation/i);
    const other = SessionManager.inMemory(cwd);
    expect(await conversation.open(other)).toBe(true);
    release();
    expect(await pending).toMatchObject({ sessionId, status: "navigated", editorText: "First" });
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    expect(await conversation.open(manager)).toBe(true);
    expect(manager.getLeafId()).toBeNull();
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("waits for pending navigation before disposing a retained runtime", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const leaf = manager.appendThinkingLevelChange("high");
  let runtime: AgentSession | undefined;
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    if (result) runtime = result.session;
    return result;
  });

  const conversation = createConversation(
    () => {},
    () => {},
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  try {
    expect(await conversation.open(manager)).toBe(true);
    const navigate = runtime!.navigateTree.bind(runtime);
    spyOn(runtime!, "navigateTree").mockImplementation(async (target, options) => {
      await gate;
      return navigate(target, options);
    });
    const pending = conversation.navigateHistory({
      sessionId: manager.getSessionId(),
      targetId: first,
      expectedLeafId: leaf,
    });
    let closed = false;
    const closing = conversation.close().then(() => (closed = true));
    await Bun.sleep(10);
    expect(closed).toBe(false);
    release();
    await pending;
    await closing;
    expect(closed).toBe(true);
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("does not navigate during streaming or while Stop recall is unsettled", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to remain streaming")]);
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  let markStreaming!: () => void;
  const streaming = new Promise<void>((resolve) => (markStreaming = resolve));
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        markStreaming();
    },
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const sessionId = manager.getSessionId();
    const running = conversation.prompt(sessionId, "Active");
    await streaming;
    await conversation.prompt(sessionId, "Queued", undefined, "followUp");
    const leaf = manager.getLeafId()!;
    expect(
      await conversation.navigateHistory({ sessionId, targetId: leaf, expectedLeafId: leaf }),
    ).toEqual({ sessionId, status: "current", leafId: leaf });
    await rejects(
      conversation.navigateHistory({ sessionId, targetId: first, expectedLeafId: leaf }),
      /settle/i,
    );
    expect(() =>
      conversation.labelHistory({
        sessionId,
        targetId: first,
        expectedLeafId: leaf,
        label: "busy",
      }),
    ).toThrow(/settle/i);
    const app = conversationRoutes(conversation, () => {});
    const stopHistory = (request: unknown) =>
      app.request("/history/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
    expect((await stopHistory({ sessionId, targetId: first, expectedLeafId: null })).status).toBe(
      409,
    );
    expect(
      (await stopHistory({ sessionId, targetId: "missing", expectedLeafId: leaf })).status,
    ).toBe(409);
    expect(
      await (await stopHistory({ sessionId, targetId: leaf, expectedLeafId: leaf })).json(),
    ).toEqual({ ok: true, stopped: false });
    expect(conversation.snapshot().session?.activity).toBe("streaming");
    const response = await stopHistory({ sessionId, targetId: first, expectedLeafId: leaf });
    expect(response.status).toBe(200);
    const stop = await response.json();
    await running;
    const receipt = conversation.snapshot().session?.recalls?.[0];
    expect(stop).toEqual({ ok: true, stopped: true, recallId: receipt?.id });
    expect(receipt?.followUp).toEqual(["Queued"]);
    const stoppedLeaf = manager.getLeafId();
    await rejects(
      conversation.navigateHistory({ sessionId, targetId: first, expectedLeafId: stoppedLeaf }),
      /recall/i,
    );
    expect(conversation.claimRecall(sessionId, receipt!.id, null, false, () => true)).toBe(
      "claimed",
    );
    conversation.acknowledgeRecall(sessionId, receipt!.id);
    expect(
      await conversation.navigateHistory({
        sessionId,
        targetId: first,
        expectedLeafId: stoppedLeaf,
      }),
    ).toMatchObject({ status: "navigated", editorText: "First" });
  } finally {
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});
