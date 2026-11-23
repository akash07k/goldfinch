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

