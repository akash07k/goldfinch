import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { loadLlamaProvider } from "./builtin/llama";
import { createProviderSetup } from "./provider-setup";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../test-fixture";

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

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const result = read();
    if (result !== undefined) return result;
    await Bun.sleep(5);
  }
  throw new Error("Timed out waiting for provider setup");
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
    await Promise.resolve();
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

