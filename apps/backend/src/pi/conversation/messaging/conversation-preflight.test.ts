import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";
import { waitFor } from "../../../test-support/wait";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";

afterEach(cleanupFixtures);

type ProviderStream = NonNullable<
  NonNullable<ReturnType<AgentSession["modelRuntime"]["getProvider"]>>["streamSimple"]
>;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup(
  extension: string,
  compact = false,
  response?: ProviderStream,
  customProvider = false,
  persist = false,
) {
  const { root, cwd, agentDir, manager: memory } = await fixture();
  const manager = persist ? SessionManager.create(cwd, join(root, "sessions")) : memory;
  new ProjectTrustStore(agentDir).set(cwd, true);
  const providerName = customProvider ? "fixture-provider" : "anthropic";
  const modelName = customProvider ? "fixture-model" : "claude-sonnet-4-6";
  if (customProvider) {
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          [providerName]: {
            baseUrl: "http://127.0.0.1:12345/v1",
            api: "openai-completions",
            apiKey: "custom-fixture-key",
            headers: { "X-Fixture": "fixture-header" },
            models: [{ id: modelName, name: "Fixture model" }],
          },
        },
      }),
    );
  }
  if (compact || customProvider) {
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: providerName,
        defaultModel: modelName,
        compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 10 },
      }),
    );
  }
  if (compact) {
    manager.appendModelChange(providerName, modelName);
    for (let index = 0; index < 3; index++) {
      manager.appendMessage({
        role: "user",
        content: "previous ".repeat(100),
        timestamp: index * 2,
      });
      manager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "answer ".repeat(100) }],
        api: customProvider ? "openai-completions" : "anthropic-messages",
        provider: providerName,
        model: modelName,
        usage: {
          input: 2000000,
          output: 100,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2000100,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: index * 2 + 1,
      });
    }
  }
  await writeFile(join(cwd, ".pi", "extensions", "fixture.js"), extension);
  let session: AgentSession | undefined;
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    session = result?.session;
    return result;
  });
  const errors: Error[] = [];
  const events: string[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event") events.push(event.event.type);
    },
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!session?.model) throw new Error("Missing session or model");
    const provider = session.modelRuntime.getProvider(session.model.provider);
    if (!provider?.streamSimple) throw new Error("Missing provider stream");
    expect(session.modelRuntime.getProvider(session.model.provider)).toBe(provider);
    let calls = 0;
    const stream = spyOn(provider, "streamSimple").mockImplementation((model, context, options) => {
      calls++;
      if (response) return response(model, context, options);
      throw new Error("Fake provider reached; no network request made");
    });
    return {
      conversation,
      manager,
      cwd,
      errors,
      events,
      calls: () => calls,
      async close() {
        try {
          await conversation.close();
        } finally {
          stream.mockRestore();
          spy.mockRestore();
        }
      },
    };
  } catch (error) {
    spy.mockRestore();
    await conversation.close();
    throw error;
  }
}

it.each([false, true])(
  "preserves SDK authentication during compaction and prompt (custom provider: %s)",
  async (customProvider) => {
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage("Fixture summary"),
      fauxAssistantMessage("Fixture turn"),
      fauxAssistantMessage("Fixture answer"),
    ]);
    const requests: Array<{
      key?: string;
      headers?: Record<string, string | null>;
      baseUrl: string;
    }> = [];
    const f = await setup(
      "export default () => {};",
      true,
      (model, context, options) => {
        requests.push({ key: options?.apiKey, headers: options?.headers, baseUrl: model.baseUrl });
        return provider.provider.streamSimple(model, context, options);
      },
      customProvider,
    );
    try {
      await f.conversation.prompt(f.manager.getSessionId(), "fixture");
      expect(f.events).toContain("compaction_start");
      expect(f.calls()).toBe(3);
      expect(requests.map((request) => request.key)).toEqual(
        Array(3).fill(customProvider ? "custom-fixture-key" : "fixture-key"),
      );
      if (customProvider) {
        expect(requests.every((request) => request.baseUrl === "http://127.0.0.1:12345/v1")).toBe(
          true,
        );
        expect(
          requests.every((request) => request.headers?.["X-Fixture"] === "fixture-header"),
        ).toBe(true);
      }
      const compacted = f.manager.getBranch().find((entry) => entry.type === "compaction");
      expect(compacted?.summary).toContain("Fixture summary");
      expect(compacted?.summary).toContain("Fixture turn");
      const last = f.manager.getBranch().at(-1);
      expect(
        last?.type === "message" && last.message.role === "assistant" && last.message.content,
      ).toEqual([{ type: "text", text: "Fixture answer" }]);
      expect(f.errors).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

const waitingExtension = (
  hook: string,
) => `export default (pi) => pi.on("${hook}", async (_event, ctx) => {
  await ctx.ui.input("First");
  globalThis.__goldfinchPreflight.arrived();
  await globalThis.__goldfinchPreflight.wait;
  await ctx.ui.input("Second");
  return { action: "continue" };
});`;

it("acknowledges accepted preflight before the run settles", async () => {
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long fixture answer for a pending run")]);
  const f = await setup(
    `export default (pi) => pi.on("input", async (_event, ctx) => {
      await ctx.ui.input("Hold preflight");
      return { action: "continue" };
    });`,
    false,
    provider.provider.streamSimple,
  );
  try {
    const accepted = deferred();
    let acknowledgments = 0;
    const sessionId = f.manager.getSessionId();
    expect(f.conversation.snapshot().session?.canSend).toBe(true);
    const prompting = f.conversation.prompt(sessionId, "fixture", () => {
      acknowledgments++;
      accepted.resolve();
    });
    await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
    expect(f.conversation.snapshot().session?.canSend).toBe(false);
    expect(f.conversation.snapshot().session?.activity).toBe("waiting");
    expect(acknowledgments).toBe(0);
    const request = f.conversation.snapshot().session!.inputs[0]!;
    f.conversation.respond({ sessionId, id: request.id, value: "continue" });
    await accepted.promise;
    expect(acknowledgments).toBe(1);
    expect(f.conversation.snapshot().session?.idle).toBe(false);
    expect(f.conversation.snapshot().session?.canSend).toBe(true);
    expect(f.conversation.snapshot().session?.activity).toBe("streaming");
    await Promise.all([f.conversation.stop(sessionId), prompting]);
    expect(acknowledgments).toBe(1);
  } finally {
    await f.close();
  }
});

it("does not acknowledge a prompt stopped during preflight", async () => {
  const f = await setup(`export default (pi) => pi.on("input", async (_event, ctx) => {
    await ctx.ui.input("Hold preflight");
    return { action: "continue" };
  });`);
  try {
    let acknowledged = false;
    const sessionId = f.manager.getSessionId();
    const prompting = f.conversation.prompt(sessionId, "fixture", () => {
      acknowledged = true;
    });
    await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
    await Promise.all([f.conversation.stop(sessionId), prompting]);
    expect(acknowledged).toBe(false);
    expect(f.calls()).toBe(0);
  } finally {
    await f.close();
  }
});

it("records a prompt stopped during a delayed input hook without calling the model", async () => {
  const arrived = deferred();
  const release = deferred();
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([fauxAssistantMessage("Follow-up answer")]);
  const contexts: Parameters<ProviderStream>[1][] = [];
  Reflect.set(globalThis, "__goldfinchPreflight", {
    arrived: arrived.resolve,
    wait: release.promise,
  });
  const f = await setup(
    `export default (pi) => pi.on("input", async () => {
      globalThis.__goldfinchPreflight.arrived();
      await globalThis.__goldfinchPreflight.wait;
      return { action: "continue" };
    });`,
    false,
    (model, context, options) => {
      contexts.push(context);
      return provider.provider.streamSimple(model, context, options);
    },
    false,
    true,
  );
  try {
    const sessionId = f.manager.getSessionId();
    const routes = conversationRoutes(f.conversation, (error) => f.errors.push(error));
    const prompting = routes.request("/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text: "stopped prompt" }),
    });
    await arrived.promise;
    const stopping = f.conversation.stop(sessionId);
    release.resolve();
    const [, response] = await Promise.all([stopping, prompting]);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: "prompt-rejected",
        message: "Stopped prompt may be in the conversation. Check before retrying.",
      },
    });
    expect(f.calls()).toBe(0);
    const messages = f.manager
      .getBranch()
      .filter((entry) => entry.type === "message" && entry.message.role === "user");
    expect(messages).toHaveLength(1);
    expect(await readFile(f.manager.getSessionFile()!, "utf8")).toContain("stopped prompt");
    await f.conversation.prompt(sessionId, "follow-up");
    expect(f.calls()).toBe(1);
    expect(JSON.stringify(contexts[0]?.messages)).toContain("stopped prompt");
  } finally {
    release.resolve();
    await f.close();
    Reflect.deleteProperty(globalThis, "__goldfinchPreflight");
  }
});

it("does not stop preflight for a stale history navigation request", async () => {
  const f = await setup(`export default (pi) => pi.on("input", async (_event, ctx) => {
    await ctx.ui.input("Hold preflight");
    return { action: "continue" };
  });`);
  try {
    const first = f.manager.appendMessage({ role: "user", content: "First", timestamp: 1 });
    const leaf = f.manager.appendThinkingLevelChange("high");
    const sessionId = f.manager.getSessionId();
    const prompting = f.conversation.prompt(sessionId, "fixture");
    await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
    await rejects(
      f.conversation.stopHistory({ sessionId, targetId: first, expectedLeafId: leaf }),
      /settle/i,
    );
    expect(f.conversation.snapshot().session?.inputs).toHaveLength(1);
    await Promise.all([f.conversation.stop(sessionId), prompting]);
  } finally {
    await f.close();
  }
});

it.each(["input", "before_agent_start"])(
  "keeps a stopped %s hook busy until it settles and cancels later input",
  async (hook) => {
    const arrived = deferred();
    const release = deferred();
    Reflect.set(globalThis, "__goldfinchPreflight", {
      arrived: arrived.resolve,
      wait: release.promise,
    });
    const f = await setup(waitingExtension(hook));
    try {
      const sessionId = f.manager.getSessionId();
      const immediate = f.conversation.prompt(sessionId, "canceled before start");
      await Promise.all([f.conversation.stop(sessionId), immediate]);
      expect(f.calls()).toBe(0);
      const prompting = f.conversation.prompt(sessionId, "fixture");
      await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
      expect(f.conversation.snapshot().session?.idle).toBe(false);
      expect(f.conversation.prepareQuit()).toEqual([{ sessionId, cwd: f.cwd }]);
      expect(() => f.conversation.prompt(sessionId, "another")).toThrow(/quit/i);
      f.conversation.cancelQuit();
      expect(f.conversation.snapshot().session?.inputs).toHaveLength(1);
      expect(() => f.conversation.prompt(sessionId, "another")).toThrow();

      let stopped = false;
      const stopping = f.conversation.stop(sessionId).then(() => {
        stopped = true;
      });
      await arrived.promise;
      expect(stopped).toBe(false);
      expect(f.conversation.snapshot().session?.idle).toBe(false);
      expect(f.conversation.snapshot().session?.inputs).toEqual([]);
      expect(f.conversation.prepareQuit()).toEqual([{ sessionId, cwd: f.cwd }]);
      f.conversation.cancelQuit();
      expect(() => f.conversation.prompt(sessionId, "another")).toThrow();
      release.resolve();
      await Promise.all([stopping, prompting]);
      expect(f.calls()).toBe(0);
      expect(f.events).toContain("agent_start");
      expect(f.conversation.snapshot().session?.inputs).toEqual([]);
      expect(f.conversation.snapshot().session?.idle).toBe(true);
      expect(f.errors).toEqual([]);
      const next = f.conversation.prompt(sessionId, "next");
      await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
      await Promise.all([f.conversation.stop(sessionId), next]);
      expect(f.calls()).toBe(0);
    } finally {
      release.resolve();
      await f.close();
      Reflect.deleteProperty(globalThis, "__goldfinchPreflight");
    }
  },
);

it.each([false, true])(
  "aborts pre-run compaction before dispatch after Stop (custom provider: %s)",
  async (customProvider) => {
    const f = await setup(
      `export default (pi) => pi.on("input", async (_event, ctx) => {
       await ctx.ui.input("Pause");
       return { action: "continue" };
     });`,
      true,
      undefined,
      customProvider,
    );
    try {
      const sessionId = f.manager.getSessionId();
      const prompting = f.conversation.prompt(sessionId, "fixture");
      await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
      await f.conversation.stop(sessionId);
      await prompting;
      expect(f.events).toContain("compaction_start");
      expect(f.calls()).toBe(0);
      expect(f.errors).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

it("waits for preflight cancellation on confirmed Quit", async () => {
  const arrived = deferred();
  const release = deferred();
  Reflect.set(globalThis, "__goldfinchPreflight", {
    arrived: arrived.resolve,
    wait: release.promise,
  });
  const f = await setup(waitingExtension("input"));
  try {
    const sessionId = f.manager.getSessionId();
    const prompting = f.conversation.prompt(sessionId, "fixture");
    await waitFor(() => f.conversation.snapshot().session!.inputs.length === 1);
    f.conversation.prepareQuit();
    let closed = false;
    const closing = f.conversation.close().then(() => {
      closed = true;
    });
    await arrived.promise;
    expect(closed).toBe(false);
    release.resolve();
    await Promise.all([closing, prompting]);
    expect(f.calls()).toBe(0);
    expect(f.errors).toEqual([]);
  } finally {
    release.resolve();
    await f.close();
    Reflect.deleteProperty(globalThis, "__goldfinchPreflight");
  }
});
