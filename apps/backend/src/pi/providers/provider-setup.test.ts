import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { loadLlamaProvider } from "./builtin/llama";
import { validateProviderSetupState } from "contracts";
import { createProviderSetup } from "./provider-setup";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../test-fixture";
import { waitFor } from "../../test-support/wait";

afterEach(cleanupFixtures);

async function setup(
  refresh: (provider?: string) => Promise<void> = async () => {},
  settleDeviceId: () => Promise<void> = async () => {},
) {
  const { agentDir } = await fixture(false);
  const authPath = join(agentDir, "auth.json");
  const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
  return {
    authPath,
    runtime,
    setup: createProviderSetup(
      runtime,
      refresh,
      () => {},
      () => "00000000-0000-4000-8000-000000000001",
      settleDeviceId,
    ),
  };
}

it("sets and removes an API key through Pi without exposing the secret in state", async () => {
  const refreshed: (string | undefined)[] = [];
  const f = await setup(async (provider) => {
    refreshed.push(provider);
  });
  expect(
    f.setup.providers().find((provider) => provider.id === "anthropic")?.methods,
  ).toContainEqual(expect.objectContaining({ type: "api_key" }));
  const id = f.setup.login("anthropic", "api_key");
  const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
  expect(prompt.type).toBe("secret");
  f.setup.respond(id, prompt.id, "fixture-secret");
  await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));
  expect(JSON.stringify(f.setup.snapshot())).not.toContain("fixture-secret");
  expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic).toEqual({
    type: "api_key",
    key: "fixture-secret",
  });
  expect(refreshed).toEqual(["anthropic"]);
  expect((await f.setup.cancelAndWait(id)).status).toBe("complete");

  await f.setup.logout("anthropic");
  await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));
  expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic).toBeUndefined();
  expect(refreshed).toEqual(["anthropic", "anthropic"]);
  await f.setup.close();
});

it("offers Pi's Google AI Ultra sign-in", async () => {
  const f = await setup();
  try {
    const provider = f.setup.providers().find((item) => item.id === "google-ai-ultra");
    expect(provider?.methods).toContainEqual(expect.objectContaining({ type: "oauth" }));
  } finally {
    await f.setup.close();
  }
});

it("keeps the state valid when Pi marks a default sign-in option", async () => {
  const f = await setup();
  try {
    const id = f.setup.login("anthropic", "oauth");
    const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
    expect(prompt.type).toBe("select");
    const state = {
      providers: f.setup.providers(),
      flow: f.setup.snapshot(),
    };
    expect(() => validateProviderSetupState(state)).not.toThrow();
    expect((await f.setup.cancelAndWait(id)).status).toBe("canceled");
  } finally {
    await f.setup.close();
  }
});

it("cancels a pending login and rejects stale answers", async () => {
  const f = await setup();
  const id = f.setup.login("anthropic", "api_key");
  const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
  f.setup.cancel(id);
  await waitFor(() => (f.setup.snapshot()?.status === "canceled" ? true : undefined));
  expect(() => f.setup.respond(id, prompt.id, "late")).toThrow(/no longer pending/i);
  expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic).toBeUndefined();
  await f.setup.close();
});

it("asks for the optional GitHub Enterprise domain before device authorization", async () => {
  const f = await setup();
  try {
    const id = f.setup.login("github-copilot", "oauth");
    const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
    expect(prompt).toMatchObject({
      type: "text",
      message: "GitHub Enterprise URL/domain (blank for github.com)",
      placeholder: "company.ghe.com",
    });
    expect(f.setup.snapshot()?.notices).toEqual([]);
    expect((await f.setup.cancelAndWait(id)).status).toBe("canceled");
  } finally {
    await f.setup.close();
  }
});

it("reports a provider failure that settles after cancellation is requested", async () => {
  const f = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const started = new Promise<void>((resolve) => (entered = resolve));
  const login = spyOn(f.runtime, "login").mockImplementation(async () => {
    entered();
    await gate;
    throw new Error("fixture provider failure with secret");
  });
  try {
    const id = f.setup.login("anthropic", "api_key");
    await started;
    let finished = false;
    const cancellation = f.setup.cancelAndWait(id).then((outcome) => {
      finished = true;
      return outcome;
    });
    await Bun.sleep(0);
    expect(finished).toBe(false);
    release();
    const outcome = await cancellation;
    expect(outcome.status).toBe("failed");
    expect(outcome.message).toContain("Provider setup failed");
    expect(f.setup.snapshot()?.message).toContain("Provider setup failed");
    expect(f.setup.snapshot()?.message).not.toContain("secret");
  } finally {
    release();
    login.mockRestore();
    await f.setup.close();
  }
});

it("settles a queued refresh waiter when setup closes", async () => {
  const f = await setup();
  const id = f.setup.login("anthropic", "api_key");
  await waitFor(() => f.setup.snapshot()?.prompt);
  const result = f.setup.refresh(true).then(
    () => "complete",
    () => "failed",
  );
  await f.setup.close();
  expect(await result).toBe("failed");
  expect(f.setup.snapshot()?.id).toBe(id);
});

it("keeps a refresh waiter pending until cancellation and refresh finish", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let settling!: () => void;
  const entered = new Promise<void>((resolve) => (settling = resolve));
  const f = await setup(
    async () => {},
    async () => {
      settling();
      await gate;
    },
  );
  try {
    const id = f.setup.login("anthropic", "api_key");
    await waitFor(() => f.setup.snapshot()?.prompt);
    let completed = false;
    const waiting = f.setup.refresh(true).then((value) => {
      completed = true;
      return value;
    });
    f.setup.cancel(id);
    await entered;
    expect(completed).toBe(false);
    release();
    expect(await waiting).toBe("complete");
  } finally {
    release();
    await f.setup.close();
  }
});

it("keeps the busy guard while shared configuration is refreshing", async () => {
  const f = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const original = f.runtime.refresh.bind(f.runtime);
  const refresh = spyOn(f.runtime, "refresh").mockImplementation(async (options) => {
    await gate;
    return original(options);
  });
  try {
    const pending = f.setup.refresh();
    expect(() => f.setup.login("anthropic", "api_key")).toThrow(/in progress/i);
    release();
    await pending;
    const id = f.setup.login("anthropic", "api_key");
    await waitFor(() => f.setup.snapshot()?.prompt);
    f.setup.cancel(id);
    await waitFor(() => (f.setup.snapshot()?.status === "canceled" ? true : undefined));
  } finally {
    release();
    refresh.mockRestore();
    await f.setup.close();
  }
});

it("keeps other operations from reporting a llama.cpp refresh as their own", async () => {
  const f = await setup();
  delete process.env.PI_OFFLINE;
  const path = join(
    dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
    "extensions",
    "llama",
    "provider.js",
  );
  f.runtime.registerNativeProvider(await loadLlamaProvider(path));
  const status = spyOn(f.runtime, "getProviderAuthStatus").mockReturnValue({ configured: true });
  const auth = spyOn(f.runtime, "getAuth").mockResolvedValue({
    auth: { apiKey: "fixture" },
    env: { LLAMA_BASE_URL: "http://127.0.0.1:1" },
    source: "fixture",
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const refresh = spyOn(f.runtime, "refresh").mockImplementation(async () => {
    await gate;
    return { aborted: false, errors: new Map() };
  });
  try {
    const pending = f.setup.refreshLlama();
    await waitFor(() => (refresh.mock.calls.length ? true : undefined));
    await rejects(f.setup.refresh(true), /in progress/i);
    await rejects(f.setup.refreshLlama(), /in progress/i);
    expect(() => f.setup.login("anthropic", "api_key")).toThrow(/in progress/i);
    await rejects(
      f.setup.editConfiguration("anthropic", async () => {}),
      /in progress/i,
    );
    release();
    await pending;
    expect(await f.setup.refresh(true)).toBe("complete");
    const id = f.setup.login("anthropic", "api_key");
    await waitFor(() => f.setup.snapshot()?.prompt);
    await rejects(f.setup.refreshLlama(), /in progress/i);
    f.setup.cancel(id);
    await waitFor(() => (f.setup.snapshot()?.status === "canceled" ? true : undefined));
  } finally {
    release();
    status.mockRestore();
    auth.mockRestore();
    refresh.mockRestore();
    await f.setup.close();
  }
});

it("keeps the existing API key and prompt when a required key is blank", async () => {
  const f = await setup();
  try {
    const first = f.setup.login("anthropic", "api_key");
    const initialPrompt = await waitFor(() => f.setup.snapshot()?.prompt);
    f.setup.respond(first, initialPrompt.id, "existing-key");
    await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));

    const second = f.setup.login("anthropic", "api_key");
    const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
    expect(prompt.required).toBe(true);
    expect(() => f.setup.respond(second, prompt.id, "  ")).toThrow(/required/i);
    expect(f.setup.snapshot()?.prompt?.id).toBe(prompt.id);
    expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic.key).toBe("existing-key");

    f.setup.respond(second, prompt.id, "replacement-key");
    await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));
    expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic.key).toBe("replacement-key");
  } finally {
    await f.setup.close();
  }
});

it("accepts Pi's optional llama.cpp key using an isolated local server", async () => {
  const f = await setup();
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ data: [] });
    },
  });
  try {
    allowFixtureOrigin(server.url);
    const path = join(
      dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
      "extensions",
      "llama",
      "provider.js",
    );
    f.runtime.registerNativeProvider(await loadLlamaProvider(path));
    const id = f.setup.login("llama.cpp", "api_key");
    const url = await waitFor(() => f.setup.snapshot()?.prompt);
    f.setup.respond(id, url.id, `http://127.0.0.1:${server.port}`);
    const key = await waitFor(() => {
      const prompt = f.setup.snapshot()?.prompt;
      return prompt?.id !== url.id ? prompt : undefined;
    });
    expect(key.message).toBe("API key (optional)");
    expect(key.required).toBeUndefined();
    f.setup.respond(id, key.id, "");
    await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));
    expect(requests).toEqual(["GET /models"]);
    expect(JSON.parse(await readFile(f.authPath, "utf8"))["llama.cpp"]).toEqual({
      type: "api_key",
      env: { LLAMA_BASE_URL: `http://127.0.0.1:${server.port}` },
    });
  } finally {
    await f.setup.close();
    await server.stop(true);
  }
});

it("refreshes the llama.cpp catalog when configured only through environment variables", async () => {
  const f = await setup();
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (request.headers.get("authorization") !== "Bearer fixture-key")
        return new Response("Unauthorized", { status: 401 });
      requests.push(new URL(request.url).pathname);
      return Response.json({ data: [] });
    },
  });
  try {
    allowFixtureOrigin(server.url);
    delete process.env.PI_OFFLINE;
    process.env.LLAMA_BASE_URL = `http://127.0.0.1:${server.port}`;
    process.env.LLAMA_API_KEY = "fixture-key";
    const path = join(
      dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
      "extensions",
      "llama",
      "provider.js",
    );
    f.runtime.registerNativeProvider(await loadLlamaProvider(path));
    f.setup.llamaRecovery.start({ type: "list" });
    await waitFor(() => (f.setup.llamaRecovery.snapshot().status === "ready" ? true : undefined));
    await f.setup.refreshLlama();
    expect(requests).toContain("/models");
  } finally {
    await f.setup.close();
    await server.stop(true);
  }
});

it("reports a completed credential change separately from a model refresh failure", async () => {
  const f = await setup(async () => {
    throw new Error("fixture refresh failure");
  });
  const id = f.setup.login("anthropic", "api_key");
  const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
  f.setup.respond(id, prompt.id, "fixture-secret");
  await waitFor(() => (f.setup.snapshot()?.status === "failed" ? true : undefined));
  expect(f.setup.snapshot()?.message).toContain("credentials changed");
  expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic.key).toBe("fixture-secret");
  await f.setup.close();
});

it("reports safe actionable failures without exposing provider details", async () => {
  const f = await setup();
  const path = join(
    dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
    "extensions",
    "llama",
    "provider.js",
  );
  f.runtime.registerNativeProvider(await loadLlamaProvider(path));
  const login = spyOn(f.runtime, "login");
  try {
    for (const [error, expected] of [
      [
        new Error("Could not reach llama.cpp server at https://secret.example/?key=secret: failed"),
        "Cannot reach the llama.cpp router.",
      ],
      [new Error("Server is not running in llama.cpp router mode"), "must run in router mode"],
      [Object.assign(new Error("secret file"), { code: "EACCES" }), "Access denied."],
      [new Error("secret token and https://secret.example/"), "Provider setup failed."],
    ] as const) {
      login.mockRejectedValueOnce(error);
      f.setup.login("llama.cpp", "api_key");
      await waitFor(() => (f.setup.snapshot()?.status === "failed" ? true : undefined));
      const snapshot = f.setup.snapshot();
      expect(snapshot?.message).toContain(expected);
      expect(JSON.stringify(snapshot)).not.toContain("secret");
    }
  } finally {
    login.mockRestore();
    await f.setup.close();
  }
});

it("reports a provider catalog refresh failure and still refreshes retained sessions", async () => {
  const refreshed: (string | undefined)[] = [];
  const f = await setup(async (provider) => {
    refreshed.push(provider);
  });
  const refresh = spyOn(f.runtime, "refresh").mockRejectedValue(
    new Error("fixture catalog failure"),
  );
  const id = f.setup.login("anthropic", "api_key");
  const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
  f.setup.respond(id, prompt.id, "fixture-secret");
  await waitFor(() => (f.setup.snapshot()?.status === "failed" ? true : undefined));
  expect(f.setup.snapshot()?.message).toContain("provider model catalog");
  expect(refreshed).toEqual(["anthropic"]);
  expect(JSON.parse(await readFile(f.authPath, "utf8")).anthropic.key).toBe("fixture-secret");
  refresh.mockRestore();
  await f.setup.close();
});

it("waits for Pi device identity persistence before reporting the result", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => (release = resolve));
  let markSettling!: () => void;
  const settling = new Promise<void>((resolve) => (markSettling = resolve));
  const f = await setup(undefined, async () => {
    markSettling();
    await pending;
    throw new Error("fixture settings failure");
  });
  try {
    const id = f.setup.login("anthropic", "api_key");
    const prompt = await waitFor(() => f.setup.snapshot()?.prompt);
    f.setup.respond(id, prompt.id, "fixture-secret");
    await settling;
    expect(f.setup.snapshot()?.status).toBe("working");
    release();
    await waitFor(() => (f.setup.snapshot()?.status === "failed" ? true : undefined));
    expect(f.setup.snapshot()?.message).toContain("credentials changed");
    expect(f.setup.snapshot()?.message).toContain("device identity");
  } finally {
    release();
    await f.setup.close();
  }
});

it("refreshes retained sessions even if Pi reports synchronization failed after the write", async () => {
  await fixture(false);
  type Store = NonNullable<NonNullable<Parameters<typeof ModelRuntime.create>[0]>["credentials"]>;
  let credential: Awaited<ReturnType<Store["read"]>>;
  let afterWrite = () => {};
  const credentials: Store = {
    async read() {
      return credential;
    },
    async list() {
      return credential ? [{ providerId: "anthropic", type: credential.type }] : [];
    },
    async modify(_provider, update) {
      credential = await update(credential);
      afterWrite();
      return credential;
    },
    async delete() {
      credential = undefined;
      afterWrite();
    },
  };
  const runtime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    refreshOnCreate: false,
  });
  const refreshed: (string | undefined)[] = [];
  const auth = createProviderSetup(
    runtime,
    async (provider) => {
      refreshed.push(provider);
    },
    () => {},
    () => "00000000-0000-4000-8000-000000000001",
    async () => {},
  );
  const id = auth.login("anthropic", "api_key");
  afterWrite = () => auth.cancel(id);
  const prompt = await waitFor(() => auth.snapshot()?.prompt);
  auth.respond(id, prompt.id, "fixture-secret");
  await waitFor(() => (auth.snapshot()?.status === "failed" ? true : undefined));
  expect(auth.snapshot()?.message).toContain("credentials changed");
  expect(credential).toEqual({ type: "api_key", key: "fixture-secret" });
  expect(refreshed).toEqual(["anthropic"]);
  await auth.close();
});

it("opens the device-code link that already has the code filled in", async () => {
  const f = await setup();
  const provider = f.runtime.getProvider("anthropic");
  if (!provider?.auth.oauth) throw new Error("Missing test provider");
  f.runtime.registerNativeProvider({
    ...provider,
    auth: {
      ...provider.auth,
      oauth: {
        ...provider.auth.oauth,
        async login(interaction) {
          interaction.notify({
            type: "device_code",
            userCode: "ABCD",
            verificationUri: "https://example.test/device",
            verificationUriComplete: "https://example.test/device?user_code=ABCD",
          });
          return {
            type: "oauth",
            access: "access",
            refresh: "refresh",
            expires: Date.now() + 600000,
          };
        },
        async toAuth() {
          return { apiKey: "access" };
        },
      },
    },
  });
  f.setup.login("anthropic", "oauth");
  await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));
  const { flow } = validateProviderSetupState({ providers: [], flow: f.setup.snapshot() });
  expect(flow?.notices).toEqual([
    {
      type: "device_code",
      userCode: "ABCD",
      verificationUri: "https://example.test/device?user_code=ABCD",
    },
  ]);
  await f.setup.close();
});

it("handles an expired manual-code prompt and continues the same OAuth login", async () => {
  const f = await setup();
  const provider = f.runtime.getProvider("anthropic");
  if (!provider?.auth.oauth) throw new Error("Missing test provider");
  const expires = new AbortController();
  f.runtime.registerNativeProvider({
    ...provider,
    auth: {
      ...provider.auth,
      oauth: {
        ...provider.auth.oauth,
        async login(interaction, options) {
          expect(options?.getDeviceId?.()).toBe("00000000-0000-4000-8000-000000000001");
          expect(options?.agentName).toBe("Goldfinch");
          interaction.notify({ type: "auth_url", url: "https://example.test/authorize" });
          try {
            await interaction.prompt({
              type: "manual_code",
              message: "Code",
              signal: expires.signal,
            });
          } catch (error) {
            if (!(error instanceof DOMException) || error.name !== "AbortError") throw error;
          }
          const answer = await interaction.prompt({
            type: "select",
            message: "Account",
            options: [{ id: "one", label: "Account one" }],
            default: "one",
          });
          if (answer !== "one") throw new Error("Wrong account");
          return {
            type: "oauth",
            access: "access",
            refresh: "refresh",
            expires: Date.now() + 600000,
          };
        },
        async toAuth() {
          return { apiKey: "access" };
        },
      },
    },
  });
  const id = f.setup.login("anthropic", "oauth");
  const first = await waitFor(() => f.setup.snapshot()?.prompt);
  expect(first.type).toBe("manual_code");
  expect(f.setup.snapshot()?.notices).toContainEqual({
    type: "auth_url",
    url: "https://example.test/authorize",
  });
  expires.abort();
  const second = await waitFor(() => {
    const prompt = f.setup.snapshot()?.prompt;
    return prompt?.id !== first.id ? prompt : undefined;
  });
  expect(second.type).toBe("select");
  expect(
    validateProviderSetupState({ providers: f.setup.providers(), flow: f.setup.snapshot() }).flow
      ?.prompt,
  ).toMatchObject({
    type: "select",
    message: "Account",
    options: [{ id: "one", label: "Account one" }],
  });
  expect(() => f.setup.respond(id, first.id, "late")).toThrow(/no longer pending/i);
  expect(() => f.setup.respond(id, second.id, "unknown")).toThrow(/not available/i);
  f.setup.respond(id, second.id, "one");
  await waitFor(() => (f.setup.snapshot()?.status === "complete" ? true : undefined));
  expect(JSON.stringify(f.setup.snapshot())).not.toContain('"access"');
  await f.setup.close();
});
