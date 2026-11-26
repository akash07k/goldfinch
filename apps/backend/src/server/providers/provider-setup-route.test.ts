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

