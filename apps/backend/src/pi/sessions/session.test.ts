import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ExtensionError, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation/conversation";
import { startPiSession } from "./session";
import { assertIsolatedProject, cleanupFixtures, fixture, loadFaux } from "../test-fixture";

const bindings = {
  onError: ({ error }: ExtensionError) => {
    throw new Error(error);
  },
};

async function configureLlama(agentDir: string, withCatalog = true) {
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
  if (!withCatalog) return;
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
}

afterEach(cleanupFixtures);

describe("Pi session startup", () => {
  it("blocks Pi's Anthropic provider when a prompt reaches it", async () => {
    let stage = "fixture setup";
    const warning = setTimeout(
      () => console.error(`Provider guard test is waiting at ${stage}.`),
      4_000,
    );
    try {
      const { manager } = await fixture();
      stage = "loading provider fixture";
      const { normalizeContext } = await loadFaux();
      const guardedFetch = globalThis.fetch;
      const fetch = spyOn(globalThis, "fetch").mockImplementation(guardedFetch);
      try {
        stage = "starting session";
        const result = await startPiSession({
          sessionManager: manager,
          askProjectTrust: async () => true,
          bindings,
        });
        if (!result) throw new Error("Session was unexpectedly canceled");
        try {
          const model = result.session.model;
          const stream = result.session.agent.streamFunction;
          if (!model || !stream) throw new Error("Missing Pi model or stream function");
          stage = "starting provider stream";
          const events = await stream(
            model,
            normalizeContext({
              messages: [
                { role: "user", content: "Synthetic fixture prompt", timestamp: Date.now() },
              ],
            }),
            { apiKey: "fixture-key", maxRetries: 0 },
          );
          stage = "waiting for provider result";
          const message = await events.result();
          expect(fetch).toHaveBeenCalled();
          expect(message?.role).toBe("assistant");
          expect(message.errorMessage).toContain("Pi fixture blocked request");
        } finally {
          result.session.dispose();
        }
      } finally {
        fetch.mockRestore();
      }
    } finally {
      clearTimeout(warning);
    }
  }, 30_000);

  it("refuses to load ancestor context outside the isolated project", async () => {
    const { root, cwd } = await fixture();
    await writeFile(join(root, "AGENTS.md"), "outside project");
    expect(() => assertIsolatedProject(cwd)).toThrow(/would read context/);
  });

  it("refuses to load ancestor skills outside the isolated project", async () => {
    const { root } = await fixture();
    const cwd = join(root, "empty");
    await mkdir(cwd);
    await mkdir(join(root, ".agents", "skills"), { recursive: true });
    expect(() => assertIsolatedProject(cwd)).toThrow(/project resources outside/);
  });

  it("uses the saved default within the enabled model scope and its thinking level", async () => {
    const { agentDir, manager } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "anthropic",
        defaultModel: "claude-sonnet-4-6",
        enabledModels: ["anthropic/claude-haiku-4-5:high", "anthropic/claude-sonnet-4-6:low"],
      }),
    );
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.session.model?.id).toBe("claude-sonnet-4-6");
      expect(result.session.thinkingLevel).toBe("low");
    } finally {
      result.session.dispose();
    }
  });

  it("uses the first enabled model when the saved default is outside the scope", async () => {
    const { agentDir, manager } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "anthropic",
        defaultModel: "claude-opus-4-6",
        enabledModels: ["anthropic/claude-haiku-4-5:high"],
      }),
    );
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.session.model?.id).toBe("claude-haiku-4-5");
      expect(result.session.thinkingLevel).toBe("high");
    } finally {
      result.session.dispose();
    }
  });

  it("restores a session model and thinking level instead of replacing them with the scope", async () => {
    const { agentDir, manager } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ enabledModels: ["anthropic/claude-haiku-4-5:high"] }),
    );
    manager.appendModelChange("anthropic", "claude-opus-4-6");
    manager.appendThinkingLevelChange("low");
    manager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "previous" }],
      timestamp: 1,
    });
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.session.model?.id).toBe("claude-opus-4-6");
      expect(result.session.thinkingLevel).toBe("low");
    } finally {
      result.session.dispose();
    }
  });

  it("reports enabled model patterns that match no available model", async () => {
    const { agentDir, manager } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ enabledModels: ["anthropic/no-such-model"] }),
    );
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.diagnostics.some((entry) => entry.message.includes("no-such-model"))).toBe(
        true,
      );
    } finally {
      result.session.dispose();
    }
  });

  it.each([["default"], ["restored"]] as const)(
    "starts with a llama.cpp model from Pi's saved catalog (%s)",
    async (selection) => {
      const { agentDir, manager } = await fixture();
      await configureLlama(agentDir);
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify({ defaultProvider: "llama.cpp", defaultModel: "local-model" }),
      );
      if (selection === "restored") {
        manager.appendModelChange("llama.cpp", "local-model");
        manager.appendMessage({
          role: "user",
          content: [{ type: "text", text: "previous" }],
          timestamp: 1,
        });
      }
      const fixtureFetch = Object.assign(
        async () => {
          throw new Error("Unexpected router request");
        },
        { preconnect: globalThis.fetch.preconnect },
      );
      const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
      try {
        delete process.env.PI_OFFLINE;
        const result = await startPiSession({
          sessionManager: manager,
          askProjectTrust: async () => true,
          bindings,
        });
        if (!result) throw new Error("Session was unexpectedly canceled");
        try {
          expect(result.session.model?.provider).toBe("llama.cpp");
          expect(result.session.model?.id).toBe("local-model");
          expect(fetch).not.toHaveBeenCalled();
        } finally {
          result.session.dispose();
        }
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it.each(["default", "restored", "enabled"] as const)(
    "refreshes a missing llama.cpp model from its router (%s)",
    async (selection) => {
      const { agentDir, manager } = await fixture();
      await configureLlama(agentDir, false);
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify(
          selection === "enabled"
            ? { enabledModels: ["llama.cpp/local-model"] }
            : { defaultProvider: "llama.cpp", defaultModel: "local-model" },
        ),
      );
      if (selection === "restored") {
        manager.appendModelChange("llama.cpp", "local-model");
        manager.appendMessage({
          role: "user",
          content: [{ type: "text", text: "previous" }],
          timestamp: 1,
        });
      }
      delete process.env.PI_OFFLINE;
      const requests: string[] = [];
      const fixtureFetch = Object.assign(
        async (input: string | URL | Request) => {
          const url = new URL(input instanceof Request ? input.url : input);
          requests.push(url.pathname);
          if (url.origin !== "http://127.0.0.1:12345")
            throw new Error("Unexpected fixture request");
          if (url.pathname === "/models") {
            return Response.json({
              data: [{ id: "local-model", status: { value: "loaded" }, meta: { n_ctx: 8192 } }],
            });
          }
          if (url.pathname === "/props") return Response.json({});
          throw new Error("Unexpected fixture request");
        },
        { preconnect: globalThis.fetch.preconnect },
      );
      const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
      try {
        const result = await startPiSession({
          sessionManager: manager,
          askProjectTrust: async () => true,
          bindings,
        });
        if (!result) throw new Error("Session was unexpectedly canceled");
        try {
          expect(result.session.model?.provider).toBe("llama.cpp");
          expect(result.session.model?.id).toBe("local-model");
          expect(requests).toContain("/models");
          expect(await Bun.file(join(agentDir, "models-store.json")).exists()).toBe(true);
        } finally {
          result.session.dispose();
        }
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it("reports a router refresh failure without falling back", async () => {
    const { agentDir, manager } = await fixture();
    await configureLlama(agentDir, false);
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProvider: "llama.cpp", defaultModel: "local-model" }),
    );
    delete process.env.PI_OFFLINE;
    const fixtureFetch = Object.assign(
      async () => {
        throw new Error("fixture router unavailable: synthetic-secret");
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
    try {
      const error: unknown = await startPiSession({
        sessionManager: manager,
        askProjectTrust: async () => true,
        bindings,
      }).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error("Expected a router refresh error");
      expect(error.message).toContain("Cannot refresh the llama.cpp model catalog");
      expect(error.message).not.toContain("synthetic-secret");
      expect(error.cause).toBeUndefined();
    } finally {
      fetch.mockRestore();
    }
  });

  it.each([["anthropic"], ["llama.cpp"]] as const)(
    "does not refresh an unselected llama.cpp model with default provider %s",
    async (defaultProvider) => {
      const { agentDir, manager } = await fixture();
      await configureLlama(agentDir, false);
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify({
          defaultProvider,
          defaultModel: defaultProvider === "anthropic" ? "claude-sonnet-4-6" : "local-model",
          enabledModels:
            defaultProvider === "anthropic"
              ? ["anthropic/claude-sonnet-4-6", "llama.cpp/local-model"]
              : ["anthropic/claude-sonnet-4-6"],
        }),
      );
      delete process.env.PI_OFFLINE;
      const fixtureFetch = Object.assign(
        async () => {
          throw new Error("Unexpected router request");
        },
        { preconnect: globalThis.fetch.preconnect },
      );
      const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
      try {
        const result = await startPiSession({
          sessionManager: manager,
          askProjectTrust: async () => true,
          bindings,
        });
        if (!result) throw new Error("Session was unexpectedly canceled");
        try {
          expect(result.session.model?.provider).toBe("anthropic");
          expect(fetch).not.toHaveBeenCalled();
        } finally {
          result.session.dispose();
        }
      } finally {
        fetch.mockRestore();
      }
    },
  );

  it.each([true, false])(
    "rejects an unavailable configured llama.cpp model instead of falling back (other credentials: %s)",
    async (otherCredentials) => {
      const { agentDir, manager } = await fixture(otherCredentials);
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify({ defaultProvider: "llama.cpp", defaultModel: "local-model" }),
      );
      await rejects(
        startPiSession({ sessionManager: manager, askProjectTrust: async () => true, bindings }),
        /Cannot restore the configured llama\.cpp model "local-model"/,
      );
    },
  );

  it("rejects an unavailable restored llama.cpp model instead of falling back", async () => {
    const { manager } = await fixture();
    manager.appendModelChange("llama.cpp", "local-model");
    manager.appendMessage({
      role: "user",
      content: [{ type: "text", text: "previous" }],
      timestamp: 1,
    });
    await rejects(
      startPiSession({ sessionManager: manager, askProjectTrust: async () => true, bindings }),
      /Cannot restore the configured llama\.cpp model "local-model"/,
    );
  });

  it("selects an enabled llama.cpp model from Pi's saved catalog", async () => {
    const { agentDir, manager } = await fixture();
    await configureLlama(agentDir);
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ enabledModels: ["llama.cpp/local-model"] }),
    );
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.session.model?.provider).toBe("llama.cpp");
      expect(result.session.model?.id).toBe("local-model");
    } finally {
      result.session.dispose();
    }
  });

  it("accepts an independently configured llama.cpp provider", async () => {
    const { agentDir, manager } = await fixture();
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "llama.cpp": {
            baseUrl: "http://127.0.0.1:12345/v1",
            api: "openai-completions",
            apiKey: "fixture-key",
            models: [{ id: "local-model", name: "Local model" }],
          },
        },
      }),
    );
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProvider: "llama.cpp", defaultModel: "local-model" }),
    );
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.session.model?.provider).toBe("llama.cpp");
      expect(result.session.model?.baseUrl).toBe("http://127.0.0.1:12345/v1");
      expect(result.diagnostics.some((entry) => entry.message.includes("built-in llama.cpp"))).toBe(
        false,
      );
    } finally {
      result.session.dispose();
    }
  });

  it("loads trusted project extensions and binds their startup event", async () => {
    const { cwd, agentDir, marker, manager } = await fixture();
    const errors: string[] = [];
    const before = process.cwd();
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings: { onError: (error) => errors.push(error.error) },
    });
    expect(result).toBeDefined();
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(result.session.model?.provider).toBe("anthropic");
      expect(result.session.sessionManager.getCwd()).toBe(cwd);
      expect(await readFile(marker, "utf8")).toBe("started");
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBe(true);
      expect(process.cwd()).toBe(before);
      expect(errors).toEqual([]);
    } finally {
      result.session.dispose();
    }
  });

  it("reports denial and does not load project extensions", async () => {
    const { cwd, agentDir, marker, manager } = await fixture();
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => false,
      bindings,
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    try {
      expect(await Bun.file(marker).exists()).toBe(false);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBe(false);
      expect(result.diagnostics.some((entry) => entry.message.includes("untrusted"))).toBe(true);
    } finally {
      result.session.dispose();
    }
  });

  it("stops startup without saving when trust is canceled", async () => {
    const { cwd, agentDir, manager } = await fixture();
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => undefined,
      bindings,
    });
    expect(result).toBeUndefined();
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
    let notify = () => {};
    const waiting = new Promise<void>((resolve) => (notify = resolve));
    const conversation = createConversation(
      (event) => {
        if (event.type === "conversation-state" && event.session?.inputs.length) notify();
      },
      () => {},
    );
    const opening = conversation.open(manager);
    await waiting;
    await conversation.close();
    expect(await opening).toBe(false);
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
  });

  it("bridges trust and extension input while a Pi session starts", async () => {
    const { cwd, marker, manager } = await fixture();
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `import { writeFileSync } from "node:fs";
       export default (pi) => pi.on("session_start", async (_event, ctx) => {
         const answer = await ctx.ui.input("Startup input");
         writeFileSync(${JSON.stringify(marker)}, answer ?? "canceled");
       });`,
    );
    const methods: string[] = [];
    const errors: Error[] = [];
    const conversation = createConversation(
      (event) => {
        if (event.type !== "conversation-state") return;
        const request = event.session?.inputs[0];
        if (!request) return;
        methods.push(request.method);
        conversation.respond({
          sessionId: request.sessionId,
          id: request.id,
          value: request.method === "project-trust" ? true : "fixture answer",
        });
      },
      (error) => errors.push(error),
    );
    try {
      await conversation.open(manager);
      expect(methods).toEqual(["project-trust", "input"]);
      expect(await readFile(marker, "utf8")).toBe("fixture answer");
      expect(conversation.snapshot().session?.status).toBe("ready");
      expect(errors).toEqual([]);
    } finally {
      await conversation.close();
    }
  });

  it("reports an extension that fails to load", async () => {
    const { cwd, manager, marker } = await fixture();
    await writeFile(
      join(cwd, ".pi", "extensions", "broken.js"),
      'throw new Error("fixture failure")',
    );
    await rejects(
      startPiSession({
        sessionManager: manager,
        askProjectTrust: async () => true,
        bindings,
      }),
      /fixture failure/,
    );
    expect(await Bun.file(marker).exists()).toBe(false);
  });

  it("reports invalid Pi model configuration instead of silently ignoring it", async () => {
    const { agentDir, manager, marker } = await fixture();
    await writeFile(join(agentDir, "models.json"), "{");
    await rejects(
      startPiSession({ sessionManager: manager, askProjectTrust: async () => true, bindings }),
      /models\.json/i,
    );
    expect(await Bun.file(marker).exists()).toBe(false);
  });

  it("reports missing model credentials instead of starting a session", async () => {
    const { manager, marker } = await fixture(false);
    await rejects(
      startPiSession({
        sessionManager: manager,
        askProjectTrust: async () => true,
        bindings,
      }),
      /model/i,
    );
    expect(await Bun.file(marker).exists()).toBe(false);
  });
});
