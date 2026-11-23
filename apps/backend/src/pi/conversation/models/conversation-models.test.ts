import { afterEach, expect, it, spyOn } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { validateModelCatalog } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("refreshes retained session catalogs without interrupting an active response", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to remain streaming")]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result && options.sessionManager.getSessionId() === first.getSessionId())
      result.session.agent.streamFunction = provider.provider.streamSimple;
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
    expect(await conversation.open(first)).toBe(true);
    const running = conversation.prompt(first.getSessionId(), "hello");
    await Promise.race([
      streaming,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for streaming");
      }),
    ]);
    expect(await conversation.open(second)).toBe(true);
    expect(
      (await conversation.catalog(second.getSessionId())).all.some((m) => m.provider === "openai"),
    ).toBe(false);
    await writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({
        anthropic: { type: "api_key", key: "fixture-key" },
        openai: { type: "api_key", key: "fixture-openai-key" },
      }),
    );
    await conversation.refreshProviderModels("openai");
    expect(
      (await conversation.catalog(second.getSessionId())).all.some((m) => m.provider === "openai"),
    ).toBe(true);
    expect(
      conversation.snapshot().background?.find((item) => item.sessionId === first.getSessionId())
        ?.idle,
    ).toBe(false);
    await running;
    expect(await conversation.open(first)).toBe(true);
    expect(
      (await conversation.catalog(first.getSessionId())).all.some((m) => m.provider === "openai"),
    ).toBe(true);
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("refreshes a session whose model runtime was created before credentials changed", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => (release = resolve));
  let markCreated!: () => void;
  const created = new Promise<void>((resolve) => (markCreated = resolve));
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    if (options.sessionManager.getSessionId() !== second.getSessionId()) return original(options);
    return original({
      ...options,
      onModelRuntime: async (runtime) => {
        markCreated();
        await blocked;
        await options.onModelRuntime?.(runtime);
      },
    });
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let opening: Promise<boolean> | undefined;
  try {
    expect(await conversation.open(first)).toBe(true);
    opening = conversation.open(second);
    await Promise.race([
      created,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for the starting runtime");
      }),
    ]);
    await writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({
        anthropic: { type: "api_key", key: "fixture-key" },
        openai: { type: "api_key", key: "fixture-openai-key" },
      }),
    );
    await conversation.refreshProviderModels("openai");
    release();
    expect(await opening).toBe(true);
    expect(
      (await conversation.catalog(second.getSessionId())).all.some((m) => m.provider === "openai"),
    ).toBe(true);
  } finally {
    release();
    await opening?.catch(() => {});
    await conversation.close();
    start.mockRestore();
  }
});

it.each([
  ["provider", "openai"],
  ["all providers", undefined],
])("reports %s refresh failure while still refreshing other sessions", async (_label, provider) => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  let firstSession: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (options.sessionManager.getSessionId() === first.getSessionId())
      firstSession = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    if (!firstSession) throw new Error("Missing first session");
    spyOn(firstSession.modelRuntime, "refresh").mockRejectedValue(new Error("fixture failure"));
    expect(await conversation.open(second)).toBe(true);
    await writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({
        anthropic: { type: "api_key", key: "fixture-key" },
        openai: { type: "api_key", key: "fixture-openai-key" },
      }),
    );
    const failure = await conversation.refreshProviderModels(provider).then(
      () => undefined,
      (error: unknown) => error,
    );
    if (!(failure instanceof Error)) throw new Error("Expected session model refresh to fail");
    expect(failure.message).toBe("Cannot refresh one or more session model catalogs.");
    expect(
      (await conversation.catalog(second.getSessionId())).all.some((m) => m.provider === "openai"),
    ).toBe(true);
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("waits for a model catalog request before disposing its runtime", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let session: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    session = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let release = () => {};
  let closing: Promise<void> | undefined;
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!session) throw new Error("Missing session");
    const available = await session.modelRuntime.getAvailable();
    const pending = new Promise<typeof available>((resolve) => {
      release = () => resolve(available);
    });
    spyOn(session.modelRuntime, "getAvailable").mockReturnValue(pending);
    const dispose = spyOn(session, "dispose");
    const catalog = conversation.catalog(manager.getSessionId());
    closing = conversation.close();
    const completed = await Promise.race([
      closing.then(() => true),
      Bun.sleep(50).then(() => false),
    ]);
    expect(completed).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    release();
    await catalog;
    await closing;
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    release();
    try {
      await (closing ?? conversation.close());
    } finally {
      start.mockRestore();
    }
  }
});

