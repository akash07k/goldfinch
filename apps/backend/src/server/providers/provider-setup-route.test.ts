import { afterEach, expect, it, spyOn } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  defaultSettings,
  validateProviderSetupState,
  type ClassifiedFeedback,
  type Settings,
} from "contracts";
import { CredentialSettlementError } from "../../pi/conversation/lifecycle/conversation-runtime";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

async function setup(settings: Settings = defaultSettings) {
  const { root, agentDir } = await fixture(false);
  const errors: Error[] = [];
  const feedback: ClassifiedFeedback[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
    (event) => feedback.push(event),
  );
  const request = (method: "GET" | "POST", body?: unknown, origin = "http://127.0.0.1:1234") =>
    handler.app.request("http://127.0.0.1:1234/api/providers", {
      method,
      headers: { origin, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  async function state() {
    const response = await request("GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return validateProviderSetupState(await response.json());
  }
  async function until(predicate: (value: Awaited<ReturnType<typeof state>>) => boolean) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const value = await state();
      if (predicate(value)) return value;
      await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for provider setup");
  }
  return { agentDir, errors, feedback, handler, request, state, until };
}

it("returns the settled provider outcome when cancellation is requested with a wait", async () => {
  const f = await setup();
  try {
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    const pending = await f.until((state) => Boolean(state.flow?.prompt));
    if (!pending.flow) throw new Error("Missing provider flow");
    const response = await f.request("POST", {
      type: "cancel",
      id: pending.flow.id,
      waitForCompletion: true,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    if (typeof body !== "object" || body === null || !("flow" in body))
      throw new Error("Missing settled outcome");
    const outcome = validateProviderSetupState({ providers: [], flow: body.flow }).flow;
    expect(outcome).toMatchObject({ id: pending.flow.id, status: "canceled" });
    expect(outcome?.prompt).toBeUndefined();
  } finally {
    await f.handler.close();
  }
});

it("identifies saved provider definitions without returning their contents", async () => {
  const f = await setup();
  try {
    await writeFile(
      join(f.agentDir, "models.json"),
      JSON.stringify({
        providers: {
          local: {
            baseUrl: "http://localhost:1234/v1",
            api: "openai-completions",
            headers: { "X-Test": "fixture-secret" },
          },
        },
      }),
    );
    const state = await f.state();
    const provider = state.providers.find((entry) => entry.id === "local");
    expect(provider?.hasDefinition).toBe(true);
    expect(provider?.status.configured).toBe(false);
    expect(JSON.stringify(state)).not.toContain("fixture-secret");
  } finally {
    await f.handler.close();
  }
});

it("keeps authentication available when saved definitions cannot be read", async () => {
  const f = await setup();
  try {
    await f.state();
    await writeFile(join(f.agentDir, "models.json"), "{ invalid");
    const state = await f.state();
    expect(state.configurationError).toContain("Cannot read Pi provider definitions");
    expect(state.providers.some((provider) => provider.id === "anthropic")).toBe(true);
  } finally {
    await f.handler.close();
  }
});

it.each([
  ["invalid JSON", "{ invalid", true],
  ["invalid Pi schema", JSON.stringify({ providers: { anthropic: { baseUrl: 123 } } }), false],
])("keeps authentication available with %s at startup", async (_label, contents, unreadable) => {
  const f = await setup();
  try {
    await writeFile(join(f.agentDir, "models.json"), contents);
    const state = await f.state();
    expect(state.configurationError).toContain("Cannot refresh Pi provider configuration");
    expect(state.configurationError?.includes("Cannot read Pi provider definitions")).toBe(
      unreadable,
    );
    expect(state.providers.some((provider) => provider.id === "anthropic")).toBe(true);
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    const pending = await f.until((value) => Boolean(value.flow?.prompt));
    if (!pending.flow) throw new Error("Missing provider flow");
    expect((await f.request("POST", { type: "cancel", id: pending.flow.id })).status).toBe(200);
    await f.until((value) => value.flow?.status === "canceled");
    await writeFile(join(f.agentDir, "models.json"), JSON.stringify({ providers: {} }));
    expect((await f.request("POST", { type: "refresh" })).status).toBe(200);
    expect((await f.state()).configurationError).toBeUndefined();
  } finally {
    await f.handler.close();
  }
});

it("sets up a provider without a conversation and does not return the credential", async () => {
  const settings: Settings = { ...defaultSettings };
  const f = await setup(settings);
  try {
    expect((await f.state()).flow).toBeNull();
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    const pending = await f.until((value) => Boolean(value.flow?.prompt));
    if (!pending.flow?.prompt) throw new Error("Missing provider prompt");
    expect(
      (
        await f.request("POST", {
          type: "respond",
          id: pending.flow.id,
          promptId: pending.flow.prompt.id,
          value: "fixture-secret",
        })
      ).status,
    ).toBe(200);
    const complete = await f.until((value) => value.flow?.status === "complete");
    expect(
      complete.providers.find((provider) => provider.id === "anthropic")?.status.configured,
    ).toBe(true);
    expect(JSON.stringify(complete)).not.toContain("fixture-secret");
    expect(f.feedback).toEqual([
      expect.objectContaining({
        kind: "completion",
        message: "anthropic: Sign in complete.",
        speech: true,
        sound: true,
      }),
    ]);
    expect(JSON.stringify(f.feedback)).not.toContain("fixture-secret");
    expect(JSON.parse(await readFile(join(f.agentDir, "auth.json"), "utf8")).anthropic.key).toBe(
      "fixture-secret",
    );
    settings.feedback = { events: { completion: { speech: false, sound: false } } };
    expect((await f.request("POST", { type: "logout", provider: "anthropic" })).status).toBe(200);
    await f.until(
      (value) => value.flow?.operation === "logout" && value.flow.status === "complete",
    );
    expect(f.feedback).toHaveLength(2);
    expect(f.feedback[1]).toEqual(
      expect.objectContaining({
        kind: "completion",
        message: "anthropic: Credential removal complete.",
        speech: false,
        sound: false,
      }),
    );
    expect(f.errors).toEqual([]);
  } finally {
    await f.handler.close();
  }
});

it("reports a provider failure with configured feedback preferences and no private details", async () => {
  const f = await setup({
    ...defaultSettings,
    feedback: {
      events: { error: { speech: false, sound: true } },
      soundOrder: "simultaneous",
      soundTheme: "fixture",
    },
  });
  await f.state();
  const login = spyOn(ModelRuntime.prototype, "login").mockRejectedValue(
    new Error("fixture-secret https://example.test/private"),
  );
  try {
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    await f.until((value) => value.flow?.status === "failed");
    expect(f.feedback).toEqual([
      {
        kind: "error",
        operationId: expect.any(String),
        message: "anthropic: Sign in failed.",
        completion: false,
        speech: false,
        sound: true,
        soundOrder: "simultaneous",
        soundTheme: "fixture",
      },
    ]);
  } finally {
    login.mockRestore();
    await f.handler.close();
  }
});

it("honors changes to Pi's built-in llama.cpp setting on explicit refresh", async () => {
  const f = await setup();
  const settings = join(f.agentDir, "settings.json");
  try {
    await writeFile(settings, JSON.stringify({ extensions: ["-builtin:llama.cpp"] }));
    expect((await f.state()).providers.some((provider) => provider.id === "llama.cpp")).toBe(false);
    await writeFile(settings, JSON.stringify({ extensions: [] }));
    const response = await f.request("POST", { type: "refresh" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, refresh: "complete" });
    expect((await f.state()).providers.some((provider) => provider.id === "llama.cpp")).toBe(true);
    await writeFile(settings, JSON.stringify({ extensions: ["-builtin:llama.cpp"] }));
    expect((await f.request("POST", { type: "refresh" })).status).toBe(200);
    expect((await f.state()).providers.some((provider) => provider.id === "llama.cpp")).toBe(false);
    await writeFile(settings, JSON.stringify({ extensions: ["!builtin:*"] }));
    expect((await f.request("POST", { type: "refresh" })).status).toBe(200);
    expect((await f.state()).providers.some((provider) => provider.id === "llama.cpp")).toBe(false);
  } finally {
    await f.handler.close();
  }
});

it("refreshes external credentials and models after an active login without networking", async () => {
  const f = await setup();
  function forbidFetch(): never {
    throw new Error("Unexpected provider network request");
  }
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(forbidFetch, { preconnect: forbidFetch }),
  );
  try {
    expect(
      (await f.state()).providers.find((provider) => provider.id === "openai")?.status.configured,
    ).toBe(false);
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    const pending = await f.until((value) => Boolean(value.flow?.prompt));
    if (!pending.flow) throw new Error("Missing provider flow");
    await writeFile(
      join(f.agentDir, "auth.json"),
      JSON.stringify({ openai: { type: "api_key", key: "external-fixture" } }),
    );
    await writeFile(
      join(f.agentDir, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: "http://127.0.0.1:1/v1",
            api: "openai-completions",
            apiKey: "fixture-local-key",
            models: [{ id: "local", name: "Local", contextWindow: 1024, maxTokens: 256 }],
          },
        },
      }),
    );
    const response = await f.request("POST", { type: "refresh" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, refresh: "queued" });
    const completed = f.request("POST", { type: "refresh", waitForCompletion: true });
    expect((await f.state()).providers.find((provider) => provider.id === "openai")).toMatchObject({
      hasStoredCredential: true,
      status: { configured: false },
    });
    expect((await f.state()).providers.find((provider) => provider.id === "fixture")).toMatchObject(
      { unregistered: true, status: { configured: false } },
    );
    expect((await f.request("POST", { type: "cancel", id: pending.flow.id })).status).toBe(200);
    const result = await completed;
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, refresh: "complete" });
    const refreshed = await f.until(
      (value) =>
        value.flow?.status === "canceled" &&
        value.providers.find((provider) => provider.id === "openai")?.status.configured === true,
    );
    expect(JSON.stringify(refreshed)).not.toContain("external-fixture");
    expect(
      refreshed.providers.find((provider) => provider.id === "fixture")?.status.configured,
    ).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
    await f.handler.close();
  }
});

it("offers removal of a registered credential after refresh fails", async () => {
  const f = await setup();
  await f.state();
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockRejectedValue(new Error("failure"));
  try {
    const path = join(f.agentDir, "auth.json");
    await writeFile(path, JSON.stringify({ openai: { type: "api_key", key: "external-fixture" } }));
    expect((await f.request("POST", { type: "refresh" })).status).toBe(503);
    const stale = await f.state();
    expect(stale.providers.find((provider) => provider.id === "openai")).toMatchObject({
      hasStoredCredential: true,
      status: { configured: false },
    });
    expect((await f.request("POST", { type: "logout", provider: "openai" })).status).toBe(200);
    const finished = await f.until((value) => value.flow?.status !== "working");
    expect(finished.flow?.status).toBe("failed");
    expect(finished.flow?.message).toContain("credentials changed");
    expect(JSON.parse(await readFile(path, "utf8"))).not.toHaveProperty("openai");
  } finally {
    refresh.mockRestore();
    await f.handler.close();
  }
});

it("reports a queued refresh failure to its waiting request", async () => {
  const f = await setup();
  await f.state();
  expect(
    (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
  ).toBe(200);
  const pending = await f.until((value) => Boolean(value.flow?.prompt));
  if (!pending.flow) throw new Error("Missing provider flow");
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockRejectedValue(
    new Error("private diagnostic"),
  );
  try {
    const completed = f.request("POST", { type: "refresh", waitForCompletion: true });
    expect((await f.request("POST", { type: "cancel", id: pending.flow.id })).status).toBe(200);
    const response = await completed;
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private diagnostic");
    const canceled = await f.until((value) => value.flow?.status === "canceled");
    expect(canceled.flow?.message).toBeUndefined();
    expect(canceled.configurationError).toContain("Cannot refresh Pi provider configuration.");
  } finally {
    refresh.mockRestore();
    await f.handler.close();
  }
});

it("keeps an automatically queued refresh failure visible without changing cancellation", async () => {
  const f = await setup();
  await f.state();
  expect(
    (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
  ).toBe(200);
  const pending = await f.until((value) => Boolean(value.flow?.prompt));
  if (!pending.flow) throw new Error("Missing provider flow");
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockRejectedValue(new Error("failure"));
  try {
    expect(await (await f.request("POST", { type: "refresh" })).json()).toEqual({
      ok: true,
      refresh: "queued",
    });
    expect((await f.request("POST", { type: "cancel", id: pending.flow.id })).status).toBe(200);
    const canceled = await f.until((value) => value.flow?.status === "canceled");
    expect(canceled.flow?.message).toBeUndefined();
    expect(canceled.configurationError).toContain("Cannot refresh Pi provider configuration.");
  } finally {
    refresh.mockRestore();
    await f.handler.close();
  }
});

it("reports an explicit refresh failure without exposing provider details", async () => {
  const f = await setup();
  await f.state();
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockRejectedValue(
    new Error("private diagnostic"),
  );
  try {
    const response = await f.request("POST", { type: "refresh" });
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain("provider-refresh-failed");
    expect(body).not.toContain("private diagnostic");
  } finally {
    refresh.mockRestore();
    await f.handler.close();
  }
});

it("keeps outcomes until acknowledged without clearing a newer operation", async () => {
  const f = await setup();
  try {
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    const pending = await f.until((value) => Boolean(value.flow?.prompt));
    if (!pending.flow) throw new Error("Missing provider flow");
    const first = pending.flow.id;
    expect((await f.request("POST", { type: "acknowledge", id: first })).status).toBe(409);
    expect((await f.request("POST", { type: "cancel", id: first })).status).toBe(200);
    await f.until((value) => value.flow?.status === "canceled");
    expect(f.feedback).toEqual([
      expect.objectContaining({ kind: "completion", message: "anthropic: Sign in canceled." }),
    ]);
    expect((await f.state()).flow?.id).toBe(first);
    expect((await f.request("POST", { type: "acknowledge", id: first })).status).toBe(200);
    expect((await f.state()).flow).toBeNull();

    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    const next = await f.until((value) => Boolean(value.flow?.prompt));
    expect((await f.request("POST", { type: "acknowledge", id: first })).status).toBe(200);
    expect((await f.state()).flow?.id).toBe(next.flow?.id);
  } finally {
    await f.handler.close();
  }
});

it("rejects foreign origins and stale requests and cancels pending setup during shutdown", async () => {
  const f = await setup();
  try {
    expect((await f.request("GET", undefined, "https://example.test")).status).toBe(403);
    for (const method of ["GET", "POST"]) {
      const response = await f.handler.app.request("http://127.0.0.1:1234/api/providers/editor", {
        method,
        headers: { origin: "https://example.test" },
      });
      expect(response.status).toBe(403);
    }
    expect(
      (
        await f.request("POST", {
          type: "respond",
          id: "x",
          promptId: "x",
          value: "fixture-secret",
        })
      ).status,
    ).toBe(409);
    expect(
      (await f.request("POST", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(200);
    await f.until((value) => Boolean(value.flow?.prompt));
    await f.handler.close();
    expect(
      JSON.parse(await readFile(join(f.agentDir, "auth.json"), "utf8")).anthropic,
    ).toBeUndefined();
    expect((await f.request("GET")).status).toBe(503);
    expect(f.errors).toEqual([]);
  } finally {
    await f.handler.close();
  }
});

it("preserves credential settlement failures during shutdown", async () => {
  const f = await setup();
  await f.state();
  const settle = spyOn(ModelRuntime.prototype, "settleCredentialWrites").mockRejectedValue(
    new Error("private diagnostic"),
  );
  try {
    const failure = await f.handler.close().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(CredentialSettlementError);
  } finally {
    settle.mockRestore();
    await f.handler.close();
  }
});
