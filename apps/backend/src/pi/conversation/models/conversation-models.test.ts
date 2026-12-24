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
import { within } from "../../../test-support/wait";

afterEach(cleanupFixtures);

it("preserves Pi model labels and ranks in the validated catalog", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "first"));
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      const available = await result.session.modelRuntime.getAvailable();
      const model = available[0];
      if (!model) throw new Error("Missing fixture model");
      const ranked = { ...model, label: "preset", rank: 2 };
      spyOn(result.session.modelRuntime, "getAvailable").mockResolvedValue([ranked]);
      result.session.setScopedModels([{ model: ranked }]);
    }
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const catalog = validateModelCatalog(await conversation.catalog(manager.getSessionId()));
    expect(catalog.all[0]).toMatchObject({ label: "preset", rank: 2 });
    expect(catalog.scoped[0]).toMatchObject({ label: "preset", rank: 2 });
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("refreshes retained session catalogs without interrupting an active response", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to remain streaming")]);
  let releaseStream!: () => void;
  const streamGate = new Promise<void>((resolve) => (releaseStream = resolve));
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result && options.sessionManager.getSessionId() === first.getSessionId()) {
      result.session.agent.streamFunction = (...args) => {
        const stream = provider.provider.streamSimple(...args);
        const iterate = stream[Symbol.asyncIterator].bind(stream);
        stream[Symbol.asyncIterator] = async function* () {
          for await (const event of { [Symbol.asyncIterator]: iterate }) {
            yield event;
            if (event.type === "text_delta") await streamGate;
          }
        };
        return stream;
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
    expect(await conversation.open(first)).toBe(true);
    const running = conversation.prompt(first.getSessionId(), "hello");
    await within(streaming, "streaming");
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
    releaseStream();
    await running;
    expect(await conversation.open(first)).toBe(true);
    expect(
      (await conversation.catalog(first.getSessionId())).all.some((m) => m.provider === "openai"),
    ).toBe(true);
  } finally {
    releaseStream();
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
    await within(created, "the starting runtime");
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
    expect(failure.message).toBe("Cannot refresh one or more session provider catalogs.");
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

it("isolates model and thinking changes, restores them, and preserves global defaults", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const settings = {
    defaultProvider: "anthropic",
    defaultModel: "claude-sonnet-4-6",
    defaultThinkingLevel: "low",
    enabledModels: ["anthropic/claude-sonnet-4-6"],
  };
  await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  const app = conversationRoutes(conversation, (error) => errors.push(error));
  const request = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(first)).toBe(true);
    first.appendMessage({ role: "user", content: "previous", timestamp: Date.now() });
    const firstId = first.getSessionId();
    const models = validateModelCatalog(
      await (await request("/models", { sessionId: firstId })).json(),
    );
    expect(models.scoped).toEqual([
      expect.objectContaining({ provider: "anthropic", id: "claude-sonnet-4-6" }),
    ]);
    expect(models.all).toContainEqual(
      expect.objectContaining({ provider: "anthropic", id: "claude-opus-4-6" }),
    );
    const model = { sessionId: firstId, provider: "anthropic", id: "claude-opus-4-6" };
    expect((await request("/model", model)).status).toBe(200);
    expect((await request("/thinking", { sessionId: firstId, level: "high" })).status).toBe(200);
    expect(conversation.snapshot().session).toMatchObject({
      model: { id: "claude-opus-4-6" },
      thinkingLevel: "high",
    });
    expect(await conversation.open(second)).toBe(true);
    expect(conversation.snapshot().session).toMatchObject({
      model: { id: "claude-sonnet-4-6" },
      thinkingLevel: "low",
    });
    expect((await request("/thinking/cycle", { sessionId: firstId })).status).toBe(200);
    expect((await request("/thinking", { sessionId: firstId, level: "high" })).status).toBe(200);
    expect(conversation.snapshot().session?.thinkingLevel).toBe("low");
    expect((await request("/thinking/cycle", { sessionId: "unknown-session" })).status).toBe(409);
    expect(
      (await request("/model", { sessionId: second.getSessionId(), provider: "missing", id: "x" }))
        .status,
    ).toBe(409);
    expect(
      (await request("/thinking", { sessionId: second.getSessionId(), level: "bogus" })).status,
    ).toBe(400);
    expect(await conversation.open(first)).toBe(true);
    expect(conversation.snapshot().session).toMatchObject({
      model: { id: "claude-opus-4-6" },
      thinkingLevel: "high",
    });
    await conversation.close();
    expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"))).toEqual(settings);
    const restored = createConversation(
      () => {},
      (error) => errors.push(error),
    );
    try {
      expect(
        await restored.open(SessionManager.open(first.getSessionFile()!, undefined, cwd)),
      ).toBe(true);
      expect(restored.snapshot().session).toMatchObject({
        model: { id: "claude-opus-4-6" },
        thinkingLevel: "high",
      });
    } finally {
      await restored.close();
    }
    expect(errors).toHaveLength(2);
  } finally {
    await conversation.close();
  }
});

it("uses the current Pi model and thinking settings for queued work without changing the active request", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "stream"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage("Long enough to remain streaming"),
    fauxAssistantMessage("Queued response"),
  ]);
  const calls: Array<{ id: string; reasoning: unknown }> = [];
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      result.session.agent.streamFunction = (model, context, options) => {
        calls.push({ id: model.id, reasoning: options?.reasoning });
        return provider.provider.streamSimple(model, context, options);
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
    const id = manager.getSessionId();
    await conversation.selectModel({
      sessionId: id,
      provider: "anthropic",
      id: "claude-sonnet-4-6",
    });
    conversation.selectThinking({ sessionId: id, level: "low" });
    const running = conversation.prompt(id, "initial");
    await within(streaming, "streaming");
    await conversation.prompt(id, "follow-up", undefined, "followUp");
    await conversation.selectModel({ sessionId: id, provider: "anthropic", id: "claude-opus-4-6" });
    conversation.selectThinking({ sessionId: id, level: "high" });
    await running;
    expect(calls).toEqual([
      { id: "claude-sonnet-4-6", reasoning: "low" },
      { id: "claude-opus-4-6", reasoning: "high" },
    ]);
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("keeps a delayed model change on its originating session and applies Pi thinking limits", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      anthropic: { type: "api_key", key: "fixture-key" },
      "llama.cpp": {
        type: "api_key",
        key: "fixture-key",
        env: { LLAMA_BASE_URL: "http://127.0.0.1:12345" },
      },
    }),
  );
  await writeFile(
    join(agentDir, "models-store.json"),
    JSON.stringify({
      "llama.cpp": {
        models: [
          {
            id: "local-model",
            name: "Local model",
            api: "openai-completions",
            provider: "llama.cpp",
            baseUrl: "http://127.0.0.1:12345/v1",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 8192,
            maxTokens: 8192,
          },
        ],
      },
    }),
  );
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const original = piSession.startPiSession;
  const sessions = new Map<string, AgentSession>();
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) sessions.set(options.sessionManager.getSessionId(), result.session);
    return result;
  });
  let release!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let releaseClosing = () => {};
  try {
    expect(await conversation.open(first)).toBe(true);
    const session = sessions.get(first.getSessionId());
    if (!session) throw new Error("Missing first runtime");
    const supported = await session.modelRuntime.getAvailable();
    const nonReasoning = supported.find((model) => !model.reasoning);
    if (!nonReasoning) throw new Error("Fixture lacks a non-reasoning model");
    const check = session.modelRuntime.checkAuth.bind(session.modelRuntime);
    const auth = spyOn(session.modelRuntime, "checkAuth").mockImplementation(async (...args) => {
      markStarted();
      await gate;
      return check(...args);
    });
    const pending = conversation.selectModel({
      sessionId: first.getSessionId(),
      provider: nonReasoning.provider,
      id: nonReasoning.id,
    });
    await started;
    expect(conversation.snapshot().session?.idle).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    const secondModel = conversation.snapshot().session?.model;
    expect(conversation.prepareQuit()).toContainEqual({ sessionId: first.getSessionId(), cwd });
    conversation.cancelQuit();
    release();
    await pending;
    auth.mockRestore();
    expect(conversation.snapshot().session?.model).toEqual(secondModel);
    expect(await conversation.open(first)).toBe(true);
    expect(conversation.snapshot().session?.model?.id).toBe(nonReasoning.id);
    expect(conversation.selectThinking({ sessionId: first.getSessionId(), level: "max" })).toEqual({
      level: "off",
    });
    expect(conversation.cycleThinking(first.getSessionId())).toEqual({ level: null });
    const another = supported.find((model) => model.id !== nonReasoning.id);
    if (!another) throw new Error("Fixture lacks another model");
    let closingStarted!: () => void;
    const closingGate = new Promise<void>((resolve) => (releaseClosing = resolve));
    const closingReady = new Promise<void>((resolve) => (closingStarted = resolve));
    const delayedAuth = spyOn(session.modelRuntime, "checkAuth").mockImplementation(async () => {
      closingStarted();
      await closingGate;
      return check(nonReasoning.provider);
    });
    const dispose = spyOn(session, "dispose");
    const lastChange = conversation.selectModel({
      sessionId: first.getSessionId(),
      provider: another.provider,
      id: another.id,
    });
    await closingReady;
    const closing = conversation.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dispose).not.toHaveBeenCalled();
    releaseClosing();
    await lastChange;
    await closing;
    expect(dispose).toHaveBeenCalledTimes(1);
    delayedAuth.mockRestore();
    dispose.mockRestore();
  } finally {
    release();
    releaseClosing();
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
});
