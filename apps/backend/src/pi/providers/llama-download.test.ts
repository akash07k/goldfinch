import { afterEach, expect, it } from "bun:test";
import { validateLlamaRecoveryState, type LlamaRecoveryState } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../test-fixture";
import { loadBundledLlamaClient, type LlamaClient } from "./builtin/llama";
import { createLlamaRecovery } from "./llama-recovery";

afterEach(cleanupFixtures);

function harness(
  client: LlamaClient,
  refresh: () => Promise<void> = async () => {},
  onOutcome?: (state: LlamaRecoveryState) => void,
) {
  let busy = false;
  let pending = Promise.resolve();
  const recovery = createLlamaRecovery({
    connect: async () => ({ client, router: "http://127.0.0.1:1234", endpoint: "fixture" }),
    connectHuggingFace: async () => ({
      search: async () => [{ id: "owner/model", downloads: 1 }],
      details: async (id) => ({
        id,
        gated: "manual",
        quantizations: [{ name: "Q4_K_M", size: 1024 }],
      }),
    }),
    refresh,
    onOutcome,
    run(operation) {
      if (busy) throw new Error("Provider operation in progress");
      busy = true;
      pending = Promise.resolve()
        .then(operation)
        .finally(() => {
          busy = false;
        });
    },
  });
  return {
    recovery,
    settled: () => pending,
    async prepare() {
      recovery.start({ type: "list" });
      await pending;
      recovery.start({ type: "search", query: "model" });
      await pending;
      recovery.start({ type: "details", modelId: "owner/model" });
      await pending;
    },
  };
}

it("downloads a selected quantization through Pi and refreshes the catalog", async () => {
  await fixture(false);
  const requests: string[] = [];
  let downloading = false;
  let polls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (request.headers.get("authorization") !== "Bearer fixture-key")
        return new Response("Unauthorized", { status: 401 });
      if (request.method === "GET" && path === "/models") {
        const status = ++polls < 4 ? "downloading" : "unloaded";
        return Response.json({
          data: downloading ? [{ id: "owner/model:Q4_K_M", status: { value: status } }] : [],
        });
      }
      if (request.method === "POST" && path === "/models") {
        expect(await request.json()).toEqual({ model: "owner/model:Q4_K_M" });
        downloading = true;
        return Response.json({});
      }
      return new Response("Not found", { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  allowFixtureOrigin(origin);
  try {
    const Client = await loadBundledLlamaClient();
    let refreshed = 0;
    const outcomes: LlamaRecoveryState[] = [];
    const h = harness(
      new Client(origin, "fixture-key"),
      async () => {
        refreshed++;
      },
      (state) => outcomes.push(state),
    );
    await h.prepare();
    expect(outcomes).toEqual([]);
    expect(requests.some((request) => request.startsWith("POST"))).toBe(false);
    expect(() =>
      h.recovery.start({ type: "download", modelId: "owner/model", quantization: "wrong" }),
    ).toThrow();
    h.recovery.start({ type: "download", modelId: "owner/model", quantization: "Q4_K_M" });
    expect(validateLlamaRecoveryState(h.recovery.snapshot()).status).toBe("downloading");
    await h.settled();
    expect(validateLlamaRecoveryState(h.recovery.snapshot())).toMatchObject({
      status: "complete",
      message: expect.stringContaining("downloaded"),
      models: [{ id: "owner/model:Q4_K_M", status: "unloaded" }],
    });
    expect(refreshed).toBe(1);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.message).toContain("downloaded");
    expect(requests.filter((request) => request === "POST /models")).toHaveLength(1);
    expect(requests.some((request) => request.includes("/chat/completions"))).toBe(false);
  } finally {
    await server.stop(true);
  }
});

it("requests cancellation without claiming the router stopped", async () => {
  const entered = Promise.withResolvers<void>();
  const cancellations: string[] = [];
  const client: LlamaClient = {
    list: async () => [],
    load: async () => {},
    unload: async (model) => {
      cancellations.push(model);
    },
    unloadAndWait: async () => {},
    loadAndWait: async () => ({ id: "", status: { value: "unloaded" } }),
    downloadAndWait: async (_model, progress) => {
      progress({ message: "Downloading model", ratio: 0.4 });
      entered.resolve();
      await new Promise<void>(() => {});
      return [];
    },
  };
  const h = harness(client);
  await h.prepare();
  h.recovery.start({ type: "download", modelId: "owner/model", quantization: "Q4_K_M" });
  await entered.promise;
  expect(h.recovery.snapshot().progress).toBe(0.4);
  const operationId = h.recovery.snapshot().operationId;
  if (!operationId) throw new Error("Missing operation ID");
  expect(() => h.recovery.start({ type: "cancel", operationId: "stale" })).toThrow();
  h.recovery.start({ type: "cancel", operationId });
  await h.settled();
  expect(cancellations).toEqual(["owner/model:Q4_K_M"]);
  expect(h.recovery.snapshot()).toMatchObject({
    status: "uncertain",
    message: expect.stringContaining("outcome is unknown"),
  });
  expect(() =>
    h.recovery.start({ type: "download", modelId: "owner/model", quantization: "Q4_K_M" }),
  ).toThrow();
});

it("does not claim a failed router download or catalog refresh succeeded", async () => {
  let downloaded = false;
  const client: LlamaClient = {
    list: async () => [],
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => ({ id: "", status: { value: "unloaded" } }),
    downloadAndWait: async (id) => [{ id, status: { value: "unloaded", failed: !downloaded } }],
  };
  const h = harness(client, async () => {
    throw new Error("refresh failed");
  });
  await h.prepare();
  h.recovery.start({ type: "download", modelId: "owner/model", quantization: "Q4_K_M" });
  await h.settled();
  expect(h.recovery.snapshot()).toMatchObject({
    status: "uncertain",
    message: expect.stringContaining("download outcome is unknown"),
  });
  h.recovery.start({ type: "list" });
  await h.settled();
  downloaded = true;
  h.recovery.start({ type: "download", modelId: "owner/model", quantization: "Q4_K_M" });
  await h.settled();
  expect(h.recovery.snapshot()).toMatchObject({
    status: "failed",
    message: expect.stringContaining("model was downloaded, but Pi's model catalog"),
  });
});
