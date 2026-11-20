import { afterEach, expect, it } from "bun:test";
import { validateLlamaRecoveryState } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../test-fixture";
import { loadBundledHuggingFace } from "./builtin/llama";
import { createLlamaRecovery } from "./llama-recovery";

afterEach(cleanupFixtures);

it("searches and inspects only on explicit actions using Pi's Hugging Face client", async () => {
  await fixture(false);
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push(`${url.pathname}${url.search}`);
      if (request.headers.get("authorization") !== "Bearer fixture-secret")
        return new Response("Unauthorized", { status: 401 });
      if (url.pathname === "/api/models")
        return Response.json([{ id: "owner/model", downloads: 42 }]);
      if (url.pathname === "/api/models/owner/model")
        return Response.json({
          id: "owner/model",
          gated: "manual",
          siblings: [{ rfilename: "model-Q4_K_M.gguf", size: 1024 }],
        });
      return new Response("Not found", { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  allowFixtureOrigin(origin);
  let pending = Promise.resolve();
  let busy = false;
  const recovery = createLlamaRecovery({
    connect: async () => {
      throw new Error("Unexpected router request");
    },
    connectHuggingFace: async () => {
      const { Client } = await loadBundledHuggingFace();
      return new Client("fixture-secret", origin);
    },
    refresh: async () => {
      throw new Error("Unexpected catalog refresh");
    },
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
  try {
    expect(requests).toEqual([]);
    expect(() => recovery.start({ type: "search", query: "  " })).toThrow();
    expect(() => recovery.start({ type: "details", modelId: "owner/model" })).toThrow();
    recovery.start({ type: "search", query: "  model  " });
    expect(validateLlamaRecoveryState(recovery.snapshot()).status).toBe("searching");
    await pending;
    expect(validateLlamaRecoveryState(recovery.snapshot()).searchResults).toEqual([
      { id: "owner/model", downloads: 42 },
    ]);
    expect(requests).toHaveLength(1);
    expect(new URL(`${origin}${requests[0]}`).searchParams.get("search")).toBe("model");
    expect(() => recovery.start({ type: "details", modelId: "other/model" })).toThrow();
    recovery.start({ type: "details", modelId: "owner/model" });
    await pending;
    expect(validateLlamaRecoveryState(recovery.snapshot()).details).toEqual({
      id: "owner/model",
      gated: "manual",
      quantizations: [{ name: "Q4_K_M", size: 1024 }],
    });
    expect(JSON.stringify(recovery.snapshot())).not.toContain("fixture-secret");
    expect(requests).toHaveLength(2);
  } finally {
    await server.stop(true);
  }
});

it("reports a search failure without exposing provider errors or stale results", async () => {
  let pending = Promise.resolve();
  let fail = false;
  const recovery = createLlamaRecovery({
    connect: async () => {
      throw new Error("Unexpected router request");
    },
    connectHuggingFace: async () => ({
      search: async () => {
        if (fail) throw new Error("fixture-secret");
        return [{ id: "owner/model", downloads: 1 }];
      },
      details: async (id) => ({ id, gated: false, quantizations: [] }),
    }),
    refresh: async () => {},
    run(operation) {
      pending = Promise.resolve().then(operation);
    },
  });
  recovery.start({ type: "search", query: "model" });
  await pending;
  fail = true;
  recovery.start({ type: "search", query: "another" });
  await pending;
  const state = validateLlamaRecoveryState(recovery.snapshot());
  expect(state.status).toBe("failed");
  expect(state.message).toContain("Cannot read Hugging Face");
  expect(state.searchResults).toBeUndefined();
  expect(JSON.stringify(state)).not.toContain("fixture-secret");
});
