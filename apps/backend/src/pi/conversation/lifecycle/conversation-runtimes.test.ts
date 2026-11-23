import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { link, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { ConversationState } from "contracts";
import { createConversationAnnouncements } from "contracts";
import { encodeFrame } from "../../../control/frame";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("keeps a pending deletion exclusive without blocking other sessions", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const target = SessionManager.create(cwd, join(root, "target"));
  const other = SessionManager.create(cwd, join(root, "other"));
  const targetFile = target.getSessionFile()!;
  const otherFile = other.getSessionFile()!;
  target.appendMessage({ role: "user", content: "isolated target", timestamp: Date.now() });
  const alias = join(root, "target-alias.jsonl");
  await link(targetFile, alias);
  const aliasManager = SessionManager.open(alias, undefined, cwd);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    const token = conversation.beginDeletion(targetFile, target.getSessionId());
    expect(() => conversation.open(target)).toThrow(/deletion/i);
    expect(() => conversation.assertCanOpen(aliasManager)).toThrow(/deletion/i);
    expect(() => conversation.assertNotDeleting(targetFile)).toThrow(/deletion/i);
    expect(() => conversation.beginDeletion(otherFile, other.getSessionId())).toThrow(/deletion/i);
    expect(() => conversation.finishDeletion("wrong-token")).toThrow(/deletion/i);
    expect(() => conversation.open(target)).toThrow(/deletion/i);
    expect(await conversation.open(other)).toBe(true);
    conversation.finishDeletion(token);
    expect(() => conversation.assertCanOpen(target)).not.toThrow();
    expect(() => conversation.beginDeletion(otherFile, other.getSessionId())).toThrow(/retained/i);
    const next = conversation.beginDeletion(targetFile, target.getSessionId());
    expect(() => conversation.finishDeletion(token)).toThrow(/deletion/i);
    conversation.finishDeletion(next);
  } finally {
    await conversation.close();
  }
});

it("retains runtimes and routes pending input after switching sessions", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const requests = new Map<string, () => Promise<string | undefined>>();
  Reflect.set(globalThis, "__goldfinchRuntimeRequests", requests);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      globalThis.__goldfinchRuntimeRequests.set(
        ctx.sessionManager.getSessionId(), () => ctx.ui.input("Background input")
      );
    });`,
  );
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const sessions = new Map<string, AgentSession>();
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) sessions.set(options.sessionManager.getSessionId(), result.session);
    return result;
  });

  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    const firstSession = sessions.get(first.getSessionId());
    if (!firstSession) throw new Error("Missing first runtime");
    const secondSession = sessions.get(second.getSessionId());
    if (!secondSession?.model) throw new Error("Missing second runtime model");
    expect(conversation.snapshot().session).toMatchObject({
      activity: "idle",
      model: {
        provider: secondSession.model.provider,
        id: secondSession.model.id,
        name: secondSession.model.name,
      },
      thinkingLevel: secondSession.thinkingLevel,
      contextUsage: secondSession.getContextUsage(),
    });
    await firstSession.sendCustomMessage({
      customType: "fixture",
      content: "Background history",
      display: true,
    });
    const request = requests.get(first.getSessionId());
    if (!request) throw new Error("Missing background input fixture");
    const answer = request();
    expect(conversation.snapshot().background).toContainEqual(
      expect.objectContaining({ sessionId: first.getSessionId(), waiting: true }),
    );
    expect(conversation.prepareQuit()).toEqual([{ sessionId: first.getSessionId(), cwd }]);
    conversation.cancelQuit();
    expect(await conversation.open(first)).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);
    expect(conversation.snapshot().session?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entry: expect.objectContaining({ type: "custom_message", content: "Background history" }),
        }),
      ]),
    );
    const pending = conversation.snapshot().session?.inputs[0];
    if (!pending) throw new Error("Missing input after revisiting runtime");
    expect(await conversation.open(second)).toBe(true);
    conversation.respond({ sessionId: pending.sessionId, id: pending.id, value: "answer" });
    expect(await answer).toBe("answer");
    expect(conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
    expect(() =>
      conversation.respond({ sessionId: pending.sessionId, id: pending.id, value: "stale" }),
    ).toThrow(/no longer pending/i);
    expect(start).toHaveBeenCalledTimes(2);
    const interrupted = request();
    expect(conversation.prepareQuit()).toEqual([{ sessionId: first.getSessionId(), cwd }]);
    conversation.cancelQuit();
    await conversation.stop(first.getSessionId());
    expect(await interrupted).toBeUndefined();
    expect(conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
    const next = request();
    const secondRequest = requests.get(second.getSessionId());
    if (!secondRequest) throw new Error("Missing selected input fixture");
    const secondAnswer = secondRequest();
    firstSession.setSessionName("Background session");
    second.appendMessage({
      role: "user",
      content: `Second conversation\0${"x".repeat(70_000)}`,
      timestamp: Date.now(),
    });
    const active = conversation.prepareQuit();
    expect(active).toEqual([
      { sessionId: first.getSessionId(), cwd, name: "Background session" },
      { sessionId: second.getSessionId(), cwd, name: `Second conversation ${"x".repeat(100)}...` },
    ]);
    expect(() =>
      encodeFrame(
        new TextEncoder().encode(
          JSON.stringify({
            type: "quit-state",
            sessions: active,
            drafts: { status: "ready", atRisk: 0 },
          }),
        ),
      ),
    ).not.toThrow();
    conversation.cancelQuit();
    const selectedInput = conversation.snapshot().session?.inputs[0];
    if (!selectedInput) throw new Error("Missing selected input after cancel");
    conversation.respond({
      sessionId: selectedInput.sessionId,
      id: selectedInput.id,
      value: "kept",
    });
    expect(await secondAnswer).toBe("kept");
    await conversation.close();
    expect(await next).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
      Reflect.deleteProperty(globalThis, "__goldfinchRuntimeRequests");
    }
  }
});

it("switches during an active response without stopping it and reuses the saved session", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to interrupt")]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  let markStreaming!: () => void;
  const streaming = new Promise<void>((resolve) => {
    markStreaming = resolve;
  });
  const announcements: string[] = [];
  const observer = createConversationAnnouncements((message) => announcements.push(message));
  const conversation = createConversation(
    (event) => {
      observer.receive(event);
      if (event.type === "conversation-event" && event.event.type === "message_update") {
        markStreaming();
      }
    },
    () => {},
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    const prompt = conversation.prompt(first.getSessionId(), "fixture");
    await Promise.race([
      streaming,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for streaming");
      }),
    ]);
    expect(await conversation.open(second)).toBe(true);
    expect(conversation.snapshot().background).toContainEqual(
      expect.objectContaining({ sessionId: first.getSessionId(), idle: false }),
    );
    await prompt;
    expect(announcements).toContain("Session fixture: Response finished.");
    expect(conversation.snapshot().background).toContainEqual(
      expect.objectContaining({
        sessionId: first.getSessionId(),
        name: "fixture",
        responseOutcome: expect.objectContaining({ status: "finished" }),
      }),
    );
    expect(conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
    first.appendMessage({ role: "user", content: "persisted", timestamp: Date.now() });
    const reopened = SessionManager.open(first.getSessionFile()!, undefined, cwd);
    expect(await conversation.open(reopened)).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);
    const wrongCwd = spyOn(reopened, "getCwd").mockReturnValue(join(root, "other"));
    expect(() => conversation.open(reopened)).toThrow(/different identity/);
    wrongCwd.mockRestore();
    const wrongId = spyOn(reopened, "getSessionId").mockReturnValue("different-session");
    expect(() => conversation.open(reopened)).toThrow(/different identity/);
    wrongId.mockRestore();
    expect(await conversation.open(second)).toBe(true);
    expect(await conversation.open(reopened)).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("publishes and restores Pi queue snapshots without losing duplicate messages", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "queue"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to keep the stream active")]);
  const original = piSession.startPiSession;
  let session: AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      session = result.session;
      session.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });
  let markStreaming!: () => void;
  const streaming = new Promise<void>((resolve) => (markStreaming = resolve));
  const snapshots: Array<NonNullable<ConversationState["session"]>["queues"]> = [];
  const feedback: string[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        markStreaming();
      if (event.type === "conversation-state") snapshots.push(event.session?.queues);
      if (event.type === "conversation-feedback") feedback.push(event.kind);
    },
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const running = conversation.prompt(manager.getSessionId(), "initial");
    await Promise.race([
      streaming,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for streaming");
      }),
    ]);
    if (!session) throw new Error("Missing runtime");
    await conversation.prompt(manager.getSessionId(), "duplicate");
    await conversation.prompt(manager.getSessionId(), "duplicate");
    await conversation.prompt(manager.getSessionId(), "later", undefined, "followUp");
    expect(feedback).toEqual([
      "submission",
      "steering-queued",
      "steering-queued",
      "follow-up-queued",
    ]);
    const expected = { steering: ["duplicate", "duplicate"], followUp: ["later"] };
    expect(conversation.snapshot().session?.queues).toEqual(expected);
    expect(snapshots).toContainEqual(expected);
    expect(conversation.prepareQuit()).toEqual([
      { sessionId: manager.getSessionId(), cwd, name: "initial", queued: true },
    ]);
    conversation.cancelQuit();
    expect(conversation.snapshot().session?.queues).toEqual(expected);
    conversation.recallQueues(manager.getSessionId());
    const receipt = conversation.snapshot().session?.recalls?.[0];
    expect(receipt).toEqual({ id: expect.any(String), ...expected, uncertain: false });
    expect(conversation.snapshot().session?.queues).toEqual({ steering: [], followUp: [] });
    expect(session.isStreaming).toBe(true);
    if (!receipt) throw new Error("Missing recall receipt");
    expect(
      conversation.claimRecall(manager.getSessionId(), receipt.id, null, false, () => true),
    ).toBe("claimed");
    conversation.acknowledgeRecall(manager.getSessionId(), receipt.id);
    expect(conversation.snapshot().session?.recalls).toEqual([]);
    await conversation.prompt(manager.getSessionId(), "stop steering");
    await conversation.prompt(manager.getSessionId(), "stop follow-up", undefined, "followUp");
    const abort = session.abort.bind(session);
    const failedAbort = spyOn(session, "abort").mockImplementation(async () => {
      await abort();
      throw new Error("Abort failed after clearing");
    });
    try {
      await rejects(conversation.stop(manager.getSessionId()), /Abort failed/);
    } finally {
      failedAbort.mockRestore();
    }
    await running;
    expect(conversation.snapshot().session?.recalls).toEqual([
      expect.objectContaining({ steering: ["stop steering"], followUp: ["stop follow-up"] }),
    ]);
    expect(conversation.prepareQuit()).toEqual([
      { sessionId: manager.getSessionId(), cwd, name: "initial", queued: true },
    ]);
    conversation.cancelQuit();
    expect(conversation.snapshot().session?.recalls).toHaveLength(1);
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("admits a streaming submission that reaches Pi after the previous run becomes idle", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let release!: () => void;
  let markHeld!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  Reflect.set(globalThis, "__goldfinchQueueGate", { gate, markHeld });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("input", async (event) => {
      if (event.text === "racing") {
        globalThis.__goldfinchQueueGate.markHeld();
        await globalThis.__goldfinchQueueGate.gate;
      }
      return { action: "continue" };
    });`,
  );
  const manager = SessionManager.create(cwd, join(root, "queue-race"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage("First response"),
    fauxAssistantMessage("Second response"),
  ]);
  const original = piSession.startPiSession;
  let dispatches = 0;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      result.session.agent.streamFunction = (...args) => {
        dispatches++;
        return provider.provider.streamSimple(...args);
      };
    }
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
    const first = conversation.prompt(manager.getSessionId(), "initial");
    await streaming;
    const racing = conversation.prompt(manager.getSessionId(), "racing", undefined, "followUp");
    await held;
    await first;
    expect(() => conversation.prompt(manager.getSessionId(), "too early")).toThrow(/busy/i);
    release();
    await racing;
    const users = manager
      .getEntries()
      .filter((entry) => entry.type === "message" && entry.message.role === "user");
    expect(users).toHaveLength(2);
    expect(JSON.stringify(users)).toContain("racing");

    let markHeldAgain!: () => void;
    const heldAgain = new Promise<void>((resolve) => (markHeldAgain = resolve));
    const nextGate = new Promise<void>((resolve) => (release = resolve));
    Reflect.set(globalThis, "__goldfinchQueueGate", { gate: nextGate, markHeld: markHeldAgain });
    const streamingAgain = new Promise<void>((resolve) => (markStreaming = resolve));
    provider.setResponses([fauxAssistantMessage("Third response long enough to interrupt")]);
    const third = conversation.prompt(manager.getSessionId(), "third");
    await streamingAgain;
    const stopped = conversation.prompt(manager.getSessionId(), "racing", undefined, "followUp");
    await heldAgain;
    const stopping = conversation.stop(manager.getSessionId());
    expect(conversation.stop(manager.getSessionId())).toBe(stopping);
    release();
    await Promise.all([third, stopped, stopping]);
    expect(dispatches).toBe(3);
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
      Reflect.deleteProperty(globalThis, "__goldfinchQueueGate");
    }
  }
});

it("still closes other retained runtimes if one fails during shutdown", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const sessions = new Map<string, AgentSession>();
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) sessions.set(options.sessionManager.getSessionId(), result.session);
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    const firstSession = sessions.get(first.getSessionId());
    const secondSession = sessions.get(second.getSessionId());
    if (!firstSession || !secondSession) throw new Error("Missing runtime fixtures");
    const firstAbort = spyOn(firstSession, "abort").mockRejectedValueOnce(
      new Error("Fixture shutdown failed"),
    );
    const secondDispose = spyOn(secondSession, "dispose");
    await rejects(conversation.close(), /Fixture shutdown failed/);
    expect(firstAbort).toHaveBeenCalledOnce();
    expect(secondDispose).toHaveBeenCalledOnce();
  } finally {
    start.mockRestore();
  }
});

it("waits for every startup before closing retained runtimes", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const waiting = new Promise<void>((resolve) => (arrived = resolve));
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    if (options.sessionManager.getSessionId() === first.getSessionId()) {
      arrived();
      await gate;
    }
    return original(options);
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    const firstOpening = conversation.open(first);
    await waiting;
    expect(await conversation.open(second)).toBe(true);
    let finished = false;
    const closing = conversation.close().then(() => {
      finished = true;
    });
    await Bun.sleep(20);
    expect(finished).toBe(false);
    release();
    await firstOpening;
    await closing;
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("retains history produced by hidden extension preflight after switching away", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let arrived!: () => void;
  let release!: () => void;
  let finished!: () => void;
  const waiting = new Promise<void>((resolve) => (arrived = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  const done = new Promise<void>((resolve) => (finished = resolve));
  const triggers = new Map<string, () => void>();
  Reflect.set(globalThis, "__goldfinchHiddenRuntime", { arrived, gate, finished, triggers });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.on("session_start", (_event, ctx) => {
        globalThis.__goldfinchHiddenRuntime.triggers.set(
          ctx.sessionManager.getSessionId(), () => pi.sendUserMessage("Fixture")
        );
      });
      pi.on("input", async () => {
        const fixture = globalThis.__goldfinchHiddenRuntime;
        fixture.arrived();
        await fixture.gate;
        pi.sendMessage({ customType: "fixture", content: "Late history", display: true });
        fixture.finished();
        return { action: "handled" };
      });
    };`,
  );
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    const trigger = triggers.get(first.getSessionId());
    if (!trigger) throw new Error("Missing hidden-work fixture");
    trigger();
    await waiting;
    expect(conversation.snapshot().session?.idle).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    release();
    await done;
    expect(await conversation.open(first)).toBe(true);
    expect(conversation.snapshot().session?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entry: expect.objectContaining({ type: "custom_message", content: "Late history" }),
        }),
      ]),
    );
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      Reflect.deleteProperty(globalThis, "__goldfinchHiddenRuntime");
    }
  }
});
