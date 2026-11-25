import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateProviderSetupState } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import * as piSession from "../../pi/sessions/session";
import { allowFixtureOrigin, cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import { providerSetupRoute } from "./provider-setup-route";
import { createProviderSetupService } from "./provider-setup-service";

afterEach(cleanupFixtures);

it("does not claim llama.cpp was refreshed when its stored server URL is missing", async () => {
  const { root, agentDir } = await fixture(false);
  delete process.env.PI_OFFLINE;
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({ "llama.cpp": { type: "api_key", key: "fixture-key" } }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({ providers: { "llama.cpp": { apiKey: "fixture-key" } } }),
  );
  const setup = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(setup);
  try {
    const response = await app.request("http://127.0.0.1/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "refresh-llama" }),
    });
    expect(response.status).toBe(503);
  } finally {
    await setup.close();
  }
});

it("refreshes retained llama.cpp catalogs and preserves selection after unload", async () => {
  const { root, cwd, agentDir } = await fixture();
  const requests: string[] = [];
  let serverFails = false;
  let loaded = true;
  let contextWindow = 4096;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}`);
      if (serverFails) return new Response("fixture-secret", { status: 500 });
      if (request.method === "POST" && url.pathname === "/models/unload") {
        loaded = false;
        return Response.json({});
      }
      if (url.pathname === "/models")
        return Response.json({
          data: [
            {
              id: "fixture-local",
              status: { value: loaded ? "loaded" : "unloaded" },
              meta: { n_ctx: contextWindow },
            },
          ],
        });
      return Response.json({});
    },
  });
  allowFixtureOrigin(server.url);
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      anthropic: { type: "api_key", key: "fixture-key" },
      "llama.cpp": {
        type: "api_key",
        env: { LLAMA_BASE_URL: `http://127.0.0.1:${server.port}` },
      },
    }),
  );
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const setup = createProviderSetupService(root, conversation.refreshProviderModels);
  const app = providerSetupRoute(setup);
  const post = (body: unknown) =>
    app.request("http://127.0.0.1/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    expect((await post({ type: "refresh" })).status).toBe(200);
    expect(requests).toEqual([]);
    expect((await post({ type: "refresh-llama" })).status).toBe(503);
    expect(requests).toEqual([]);
    delete process.env.PI_OFFLINE;
    expect((await post({ type: "refresh-llama" })).status).toBe(200);
    expect(requests).toEqual(["GET /models", "GET /props"]);
    for (const session of [first, second]) {
      expect(await conversation.open(session)).toBe(true);
      expect(
        (await conversation.catalog(session.getSessionId())).all.some(
          (model) => model.provider === "llama.cpp" && model.id === "fixture-local",
        ),
      ).toBe(true);
    }
    expect(await conversation.open(first)).toBe(true);
    await conversation.selectModel({
      sessionId: first.getSessionId(),
      provider: "llama.cpp",
      id: "fixture-local",
    });
    expect(conversation.snapshot().session?.contextUsage?.contextWindow).toBe(4096);
    contextWindow = 8192;
    expect((await post({ type: "refresh-llama" })).status).toBe(200);
    expect(conversation.snapshot().session?.contextUsage?.contextWindow).toBe(4096);
    await conversation.selectModel({
      sessionId: first.getSessionId(),
      provider: "llama.cpp",
      id: "fixture-local",
    });
    expect(conversation.snapshot().session?.contextUsage?.contextWindow).toBe(8192);
    const recovery = (await setup.get()).llamaRecovery;
    async function untilRecovery(status: string) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const state = recovery.snapshot();
        if (state.status === status) return state;
        await Bun.sleep(5);
      }
      throw new Error(`Timed out waiting for recovery status ${status}`);
    }
    recovery.start({ type: "list" });
    await untilRecovery("ready");
    recovery.start({ type: "unload", modelId: "fixture-local" });
    await untilRecovery("complete");
    expect(conversation.snapshot().session?.model?.id).toBe("fixture-local");
    expect(
      (await conversation.catalog(first.getSessionId())).all.some(
        (model) => model.provider === "llama.cpp" && model.id === "fixture-local",
      ),
    ).toBe(false);
    serverFails = true;
    const failed = await post({ type: "refresh-llama" });
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("fixture-secret");
  } finally {
    await setup.close();
    await conversation.close();
    await server.stop(true);
  }
});

it.each(["immediate", "queued"])(
  "refreshes retained session catalogs after external changes with %s refresh",
  async (mode) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const first = SessionManager.create(cwd, join(root, "first"));
    const second = SessionManager.create(cwd, join(root, "second"));
    const third = SessionManager.create(cwd, join(root, "third"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let created!: () => void;
    const starting = new Promise<void>((resolve) => (created = resolve));
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      if (options.sessionManager.getSessionId() !== third.getSessionId()) return original(options);
      return original({
        ...options,
        onModelRuntime: async (runtime) => {
          created();
          await gate;
          await options.onModelRuntime?.(runtime);
        },
      });
    });
    const definition = (id: string) => ({
      baseUrl: "http://127.0.0.1:1/v1",
      api: "openai-completions",
      apiKey: "fixture-local-key",
      models: [{ id, name: id, contextWindow: 1024, maxTokens: 256 }],
    });
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({ providers: { old: definition("old-model") } }),
    );
    const conversation = createConversation(
      () => {},
      () => {},
    );
    const setup = createProviderSetupService(root, conversation.refreshProviderModels);
    const app = providerSetupRoute(setup);
    const post = (body: unknown) =>
      app.request("http://127.0.0.1/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    async function until(
      predicate: (state: ReturnType<typeof validateProviderSetupState>) => boolean,
    ) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const state = validateProviderSetupState(
          await (await app.request("http://127.0.0.1/")).json(),
        );
        if (predicate(state)) return state;
        await Bun.sleep(5);
      }
      throw new Error("Timed out waiting for provider setup");
    }
    let opening: Promise<boolean> | undefined;
    try {
      expect(await conversation.open(first)).toBe(true);
      expect(await conversation.open(second)).toBe(true);
      expect(
        (await conversation.catalog(second.getSessionId())).all.some((m) => m.provider === "old"),
      ).toBe(true);
      expect((await app.request("http://127.0.0.1/")).status).toBe(200);
      let flowId: string | undefined;
      if (mode === "queued") {
        expect(
          (await post({ type: "login", provider: "anthropic", method: "api_key" })).status,
        ).toBe(200);
        flowId = (await until((state) => Boolean(state.flow?.prompt))).flow?.id;
        if (!flowId) throw new Error("Missing provider flow");
      }
      opening = conversation.open(third);
      await Promise.race([
        starting,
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
      await writeFile(
        join(agentDir, "models.json"),
        JSON.stringify({ providers: { replacement: definition("new-model") } }),
      );
      const response = await post({ type: "refresh" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        ok: true,
        refresh: mode === "queued" ? "queued" : "complete",
      });
      if (flowId) {
        expect((await post({ type: "cancel", id: flowId })).status).toBe(200);
        await until((state) => state.flow?.status === "canceled");
      }
      release();
      expect(await opening).toBe(true);
      for (const session of [first, second, third]) {
        expect(await conversation.open(session)).toBe(true);
        const models = (await conversation.catalog(session.getSessionId())).all;
        expect(models.some((m) => m.provider === "openai")).toBe(true);
        expect(models.some((m) => m.provider === "replacement" && m.id === "new-model")).toBe(true);
        expect(models.some((m) => m.provider === "old")).toBe(false);
      }
    } finally {
      release();
      await opening?.catch(() => {});
      await setup.close();
      await conversation.close();
      start.mockRestore();
    }
  },
);

it("refreshes retained and starting sessions after an HTTP provider login without stopping a response", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const third = SessionManager.create(cwd, join(root, "third"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage("Long enough to remain streaming through the login"),
  ]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let created!: () => void;
  const starting = new Promise<void>((resolve) => (created = resolve));
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    if (options.sessionManager.getSessionId() === third.getSessionId())
      return original({
        ...options,
        onModelRuntime: async (runtime) => {
          created();
          await gate;
          await options.onModelRuntime?.(runtime);
        },
      });
    const result = await original(options);
    if (result && options.sessionManager.getSessionId() === first.getSessionId())
      result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  let streaming!: () => void;
  const active = new Promise<void>((resolve) => (streaming = resolve));
  const errors: Error[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update") streaming();
    },
    (error) => errors.push(error),
  );
  const setup = createProviderSetupService(root, conversation.refreshProviderModels);
  const app = providerSetupRoute(setup);
  const request = (method: "GET" | "POST", body?: unknown) =>
    app.request("http://127.0.0.1/", {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  async function until(
    predicate: (state: ReturnType<typeof validateProviderSetupState>) => boolean,
  ) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const response = await request("GET");
      expect(response.status).toBe(200);
      const state = validateProviderSetupState(await response.json());
      if (predicate(state)) return state;
      await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for provider setup");
  }
  let opening: Promise<boolean> | undefined;
  let running: Promise<unknown> | undefined;
  try {
    expect(await conversation.open(first)).toBe(true);
    running = conversation.prompt(first.getSessionId(), "hello");
    await Promise.race([
      active,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for streaming");
      }),
    ]);
    expect(await conversation.open(second)).toBe(true);
    expect(
      (await conversation.catalog(second.getSessionId())).all.some(
        (model) => model.provider === "openai",
      ),
    ).toBe(false);
    opening = conversation.open(third);
    await Promise.race([
      starting,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for the starting runtime");
      }),
    ]);
    expect(
      (await request("POST", { type: "login", provider: "openai", method: "api_key" })).status,
    ).toBe(200);
    const pending = await until((state) => Boolean(state.flow?.prompt));
    if (!pending.flow?.prompt) throw new Error("Missing provider prompt");
    expect(
      (
        await request("POST", {
          type: "respond",
          id: pending.flow.id,
          promptId: pending.flow.prompt.id,
          value: "fixture-openai-key",
        })
      ).status,
    ).toBe(200);
    await until((state) => state.flow?.status === "complete");
    expect(
      conversation.snapshot().background?.find((item) => item.sessionId === first.getSessionId())
        ?.idle,
    ).toBe(false);
    release();
    expect(await opening).toBe(true);
    for (const session of [first, second, third]) {
      expect(await conversation.open(session)).toBe(true);
      expect(
        (await conversation.catalog(session.getSessionId())).all.some(
          (model) => model.provider === "openai",
        ),
      ).toBe(true);
    }
    await running;
    expect(errors).toEqual([]);
  } finally {
    release();
    await opening?.catch(() => {});
    await running?.catch(() => {});
    await setup.close();
    await conversation.close();
    start.mockRestore();
  }
});
