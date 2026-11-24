import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../test-fixture";
import { loadLlamaProvider } from "./builtin/llama";
import { createProviderSetup } from "./provider-setup";

afterEach(cleanupFixtures);

it("bounds Pi and retained-session refresh without overlapping operations", async () => {
  const { agentDir } = await fixture(false);
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const provider = join(
    dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
    "extensions",
    "llama",
    "provider.js",
  );
  runtime.registerNativeProvider(await loadLlamaProvider(provider));
  delete process.env.PI_OFFLINE;
  const status = spyOn(runtime, "getProviderAuthStatus").mockReturnValue({ configured: true });
  const auth = spyOn(runtime, "getAuth").mockResolvedValue({
    auth: { apiKey: "fixture" },
    env: { LLAMA_BASE_URL: "http://127.0.0.1:1" },
    source: "fixture",
  });
  const refresh = spyOn(runtime, "refresh").mockResolvedValue({
    aborted: false,
    errors: new Map(),
  });
  const timeout = new AbortController();
  const timeoutSpy = spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const entered = Promise.withResolvers<AbortSignal>();
  const primaryEntered = Promise.withResolvers<void>();
  const primaryRelease = Promise.withResolvers<Awaited<ReturnType<ModelRuntime["refresh"]>>>();
  const setup = createProviderSetup(
    runtime,
    async (_provider, signal) => {
      if (!signal) throw new Error("Missing session refresh signal");
      entered.resolve(signal);
      await new Promise<void>(() => {});
    },
    () => {},
    () => "fixture",
    async () => {},
  );
  try {
    const pending = setup.refreshLlama();
    const signal = await entered.promise;
    timeout.abort(new DOMException("Timed out", "TimeoutError"));
    await rejects(pending, /timed out/i);
    expect(signal.aborted).toBe(true);

    const primaryTimeout = new AbortController();
    timeoutSpy.mockReturnValue(primaryTimeout.signal);
    refresh.mockImplementationOnce(() => {
      primaryEntered.resolve();
      return primaryRelease.promise;
    });
    const primary = setup.refreshLlama();
    await primaryEntered.promise;
    primaryTimeout.abort(new DOMException("Timed out", "TimeoutError"));
    await rejects(primary, /timed out/i);
    await rejects(setup.refreshLlama(), /in progress/i);
    let closed = false;
    const closing = setup.close().then(() => {
      closed = true;
    });
    await Bun.sleep(10);
    expect(closed).toBe(false);
    primaryRelease.resolve({ aborted: true, errors: new Map() });
    await closing;
  } finally {
    primaryRelease.resolve({ aborted: true, errors: new Map() });
    await setup.close();
    timeoutSpy.mockRestore();
    refresh.mockRestore();
    auth.mockRestore();
    status.mockRestore();
  }
});
