import { afterEach, expect, it, spyOn } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultSettings, validateLlamaRecoveryState } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../../pi/test-fixture";
import { waitFor } from "../../test-support/wait";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

async function setup(endpoint: string, offline = false) {
  const { root, agentDir } = await fixture(false);
  if (!offline) delete process.env.PI_OFFLINE;
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      "llama.cpp": {
        type: "api_key",
        key: "fixture-secret",
        env: { LLAMA_BASE_URL: endpoint },
      },
    }),
  );
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    () => {},
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const request = (path: string, body?: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/providers${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: "http://127.0.0.1:1234",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  async function state() {
    const response = await request("/llama");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return validateLlamaRecoveryState(await response.json());
  }
  const until = (status: string) =>
    waitFor(async () => {
      const current = await state();
      return current.status === status && current;
    }, `recovery status ${status}`);
  return { agentDir, handler, request, state, until };
}

it("loads and unloads a selected router model without an active conversation", async () => {
  const requests: string[] = [];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let loaded = false;
  const router = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (request.headers.get("authorization") !== "Bearer fixture-secret")
        return new Response("Unauthorized", { status: 401 });
      if (request.method === "GET" && path === "/models")
        return Response.json({
          data: [
            {
              id: "fixture-model",
              status: { value: loaded ? "loaded" : "unloaded", args: ["fixture-secret"] },
            },
          ],
        });
      if (request.method === "POST" && path === "/models/load") {
        entered.resolve();
        await release.promise;
        loaded = true;
        return Response.json({});
      }
      if (request.method === "POST" && path === "/models/unload") {
        loaded = false;
        return Response.json({});
      }
      if (request.method === "GET" && path === "/props") return Response.json({});
      return new Response("Not found", { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${router.port}`;
  const f = await setup(origin);
  allowFixtureOrigin(origin);
  try {
    expect((await f.state()).status).toBe("idle");
    expect(requests).toEqual([]);
    expect((await f.request("/llama", { type: "list" })).status).toBe(202);
    const listed = await f.until("ready");
    expect(listed).toMatchObject({
      router: origin,
      models: [{ id: "fixture-model", status: "unloaded" }],
    });
    expect(JSON.stringify(listed)).not.toContain("fixture-secret");
    expect((await f.request("/llama", { type: "load", modelId: "fixture-model" })).status).toBe(
      202,
    );
    await entered.promise;
    expect((await f.state()).status).toBe("loading");
    const busy = await f.request("/llama", { type: "list" });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({
      error: { message: "A provider operation is already in progress." },
    });
    expect(
      (await f.request("", { type: "login", provider: "anthropic", method: "api_key" })).status,
    ).toBe(409);
    release.resolve();
    const complete = await f.until("complete");
    expect(complete.message).toContain("catalog refreshed");
    expect(JSON.stringify(complete)).not.toContain("fixture-secret");
    const catalog = await readFile(join(f.agentDir, "models-store.json"), "utf8");
    expect(catalog).toContain("fixture-model");
    expect(requests.filter((entry) => entry === "POST /models/load")).toHaveLength(1);
    expect(requests.some((entry) => entry.includes("/models/unload"))).toBe(false);
    expect(requests.some((entry) => entry.includes("/chat/completions"))).toBe(false);
    expect((await f.request("/llama", { type: "unload", modelId: "fixture-model" })).status).toBe(
      202,
    );
    const unloaded = await f.until("complete");
    expect(unloaded).toMatchObject({
      message: expect.stringContaining("unloaded"),
      models: [{ id: "fixture-model", status: "unloaded" }],
    });
    expect(await readFile(join(f.agentDir, "models-store.json"), "utf8")).not.toContain(
      "fixture-model",
    );
    expect(requests.filter((entry) => entry === "POST /models/unload")).toHaveLength(1);
  } finally {
    release.resolve();
    await f.handler.close();
    await router.stop(true);
  }
});

it("blocks router requests when Pi is offline", async () => {
  const f = await setup("http://127.0.0.1:1", true);
  try {
    expect((await f.request("/llama", { type: "list" })).status).toBe(202);
    const failed = await f.until("failed");
    expect(failed.message).toContain("Pi is offline");
    expect(JSON.stringify(failed)).not.toContain("fixture-secret");
  } finally {
    await f.handler.close();
  }
});

it("blocks Hugging Face search when Pi is offline", async () => {
  const f = await setup("http://127.0.0.1:1", true);
  try {
    expect((await f.request("/llama", { type: "search", query: "fixture" })).status).toBe(202);
    const failed = await f.until("failed");
    expect(failed.message).toContain("Pi is offline");
    expect(failed.searchResults).toBeUndefined();
  } finally {
    await f.handler.close();
  }
});

it("searches, selects, and downloads through the shared manager API", async () => {
  const requests: string[] = [];
  let downloadStarted = false;
  const router = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (request.headers.get("authorization") !== "Bearer fixture-secret")
        return new Response("Unauthorized", { status: 401 });
      if (path === "/models" && request.method === "GET")
        return Response.json({
          data: downloadStarted
            ? [{ id: "owner/model:Q4_K_M", status: { value: "unloaded" } }]
            : [],
        });
      if (path === "/models" && request.method === "POST") {
        expect(await request.json()).toEqual({ model: "owner/model:Q4_K_M" });
        downloadStarted = true;
        return Response.json({});
      }
      if (path === "/props") return Response.json({});
      return new Response("Not found", { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${router.port}`;
  const f = await setup(origin);
  allowFixtureOrigin(origin);
  process.env.HF_TOKEN = "fixture-hf-secret";
  const guardedFetch = globalThis.fetch;
  const fakeFetch: typeof fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== "https://huggingface.co") return guardedFetch(input, init);
      if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-hf-secret")
        return Promise.resolve(new Response("Unauthorized", { status: 401 }));
      if (url.pathname === "/api/models")
        return Promise.resolve(Response.json([{ id: "owner/model", downloads: 12 }]));
      if (url.pathname === "/api/models/owner/model")
        return Promise.resolve(
          Response.json({
            id: "owner/model",
            gated: "manual",
            siblings: [{ rfilename: "model-Q4_K_M.gguf", size: 1024 }],
          }),
        );
      return Promise.resolve(new Response("Not found", { status: 404 }));
    },
    { preconnect: guardedFetch.preconnect },
  );
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fakeFetch);
  try {
    expect((await f.state()).status).toBe("idle");
    expect(requests).toEqual([]);
    expect((await f.request("/llama", { type: "list" })).status).toBe(202);
    await f.until("ready");
    expect((await f.request("/llama", { type: "search", query: "model" })).status).toBe(202);
    expect((await f.until("complete")).searchResults).toEqual([
      { id: "owner/model", downloads: 12 },
    ]);
    expect((await f.request("/llama", { type: "details", modelId: "owner/model" })).status).toBe(
      202,
    );
    const details = await f.until("complete");
    expect(details.details).toMatchObject({
      id: "owner/model",
      gated: "manual",
      quantizations: [{ name: "Q4_K_M", size: 1024 }],
    });
    expect(
      (
        await f.request("/llama", {
          type: "download",
          modelId: "owner/model",
          quantization: "Q4_K_M",
        })
      ).status,
    ).toBe(202);
    const downloaded = await f.until("complete");
    expect(downloaded.message).toContain("downloaded");
    expect(downloaded.models).toEqual([{ id: "owner/model:Q4_K_M", status: "unloaded" }]);
    expect(JSON.stringify(downloaded)).not.toContain("fixture-hf-secret");
    expect(requests.filter((entry) => entry === "POST /models")).toHaveLength(1);
    expect(requests.some((entry) => entry.includes("/chat/completions"))).toBe(false);
  } finally {
    fetchSpy.mockRestore();
    await f.handler.close();
    await router.stop(true);
  }
});

it("keeps router error details out of recovery state", async () => {
  const router = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ error: { message: "fixture-secret" } }, { status: 500 }),
  });
  const origin = `http://127.0.0.1:${router.port}`;
  const f = await setup(origin);
  allowFixtureOrigin(origin);
  try {
    expect((await f.request("/llama", { type: "list" })).status).toBe(202);
    const failed = await f.until("failed");
    expect(failed.router).toBe(origin);
    expect(JSON.stringify(failed)).not.toContain("fixture-secret");
    expect(failed.message).toContain("Cannot contact");
  } finally {
    await f.handler.close();
    await router.stop(true);
  }
});

it("does not display credentials embedded in the configured URL", async () => {
  const router = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("Invalid fixture request", { status: 400 }),
  });
  const origin = `http://127.0.0.1:${router.port}`;
  const endpoint = origin.replace("http://", "http://fixture-user:fixture-password@");
  const f = await setup(endpoint);
  allowFixtureOrigin(origin);
  try {
    expect((await f.request("/llama", { type: "list" })).status).toBe(202);
    const failed = await f.until("failed");
    expect(failed.router).toBe(origin);
    expect(JSON.stringify(failed)).not.toContain("fixture-user");
    expect(JSON.stringify(failed)).not.toContain("fixture-password");
  } finally {
    await f.handler.close();
    await router.stop(true);
  }
});

it("rejects malformed or unavailable model actions", async () => {
  const f = await setup("http://127.0.0.1:1", true);
  try {
    expect((await f.request("/llama", { type: "load", modelId: "" })).status).toBe(400);
    expect((await f.request("/llama", { type: "load", modelId: "missing" })).status).toBe(409);
    expect((await f.request("/llama", { type: "unload", modelId: "missing" })).status).toBe(409);
    f.handler.conversation.prepareQuit();
    expect((await f.request("/llama", { type: "list" })).status).toBe(409);
    f.handler.conversation.cancelQuit();
  } finally {
    await f.handler.close();
  }
});
