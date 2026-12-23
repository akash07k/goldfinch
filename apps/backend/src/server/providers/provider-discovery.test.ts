import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateProviderDiscoveryResult, validateProviderEditorState } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../../pi/test-fixture";
import { providerSetupRoute } from "./provider-setup-route";
import { createProviderSetupService } from "./provider-setup-service";

afterEach(cleanupFixtures);

it("discovers models only on request without saving them", async () => {
  const { root, agentDir } = await fixture(false);
  const requests: { path: string; authorization: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push({
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
      });
      return Response.json({ data: [{ id: "first" }, { id: "second" }] });
    },
  });
  allowFixtureOrigin(server.url);
  const path = join(agentDir, "models.json");
  const original = JSON.stringify({
    providers: {
      local: {
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        api: "openai-completions",
        apiKey: "fixture-key",
      },
    },
  });
  await writeFile(path, original);
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const state = validateProviderEditorState(await (await app.request("/editor")).json());
    expect(requests).toEqual([]);
    const response = await app.request("/editor/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "local", revision: state.revision }),
    });
    expect(response.status).toBe(200);
    expect(validateProviderDiscoveryResult(await response.json())).toEqual({
      models: [
        { id: "first", name: "first" },
        { id: "second", name: "second" },
      ],
    });
    expect(requests).toEqual([{ path: "/v1/models", authorization: "Bearer fixture-key" }]);
    expect(await readFile(path, "utf8")).toBe(original);
    await writeFile(path, '{"providers":{}}');
    const stale = await app.request("/editor/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "local", revision: state.revision }),
    });
    expect(stale.status).toBe(409);
    expect(requests).toHaveLength(1);
  } finally {
    await service.close();
    await server.stop(true);
  }
});

it("reports discovery failure without exposing the provider response", async () => {
  const { root, agentDir } = await fixture(false);
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      return new Response("fixture-secret", { status: 401 });
    },
  });
  allowFixtureOrigin(server.url);

  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        local: {
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          api: "openai-completions",
          apiKey: "fixture-secret",
        },
      },
    }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const state = validateProviderEditorState(await (await app.request("/editor")).json());
    const response = await app.request("/editor/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "local", revision: state.revision }),
    });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).toContain("add models manually");
    expect(text).not.toContain("fixture-secret");
    expect(requests).toBe(1);
  } finally {
    await service.close();
    await server.stop(true);
  }
});

it.each([
  {
    api: "anthropic-messages",
    keyHeader: "x-api-key",
    payload: { data: [{ id: "model-one", display_name: "Model One" }] },
    path: "/v1/models",
  },
  {
    api: "google-generative-ai",
    keyHeader: "x-goog-api-key",
    payload: { models: [{ name: "models/model-one", displayName: "Model One" }] },
    path: "/v1/models",
  },
])("discovers $api model lists", async ({ api, keyHeader, payload, path }) => {
  const { root, agentDir } = await fixture(false);
  const requests: { path: string; key: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push({ path: new URL(request.url).pathname, key: request.headers.get(keyHeader) });
      return Response.json(payload);
    },
  });
  allowFixtureOrigin(server.url);
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        local: {
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          api,
          apiKey: "fixture-key",
        },
      },
    }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const state = validateProviderEditorState(await (await app.request("/editor")).json());
    const response = await app.request("/editor/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "local", revision: state.revision }),
    });
    expect(response.status).toBe(200);
    expect(validateProviderDiscoveryResult(await response.json())).toEqual({
      models: [{ id: "model-one", name: "Model One" }],
    });
    expect(requests).toEqual([{ path, key: "fixture-key" }]);
  } finally {
    await service.close();
    await server.stop(true);
  }
});

it.each([
  ["anthropic-messages", "missing"],
  ["anthropic-messages", "repeated"],
  ["google-generative-ai", "repeated"],
  ["google-generative-ai", "failure"],
])("reports incomplete %s pagination (%s) instead of partial results", async (api, failure) => {
  const { root, agentDir } = await fixture(false);
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      requests++;
      if (requests > 1 && failure === "failure")
        return new Response("fixture-secret", { status: 503 });
      if (api === "anthropic-messages")
        return Response.json({
          data: [{ id: "first" }],
          has_more: true,
          last_id: failure === "missing" ? "" : "cursor",
        });
      return Response.json({ models: [{ name: "models/first" }], nextPageToken: "cursor" });
    },
  });
  allowFixtureOrigin(server.url);
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        local: { baseUrl: `http://127.0.0.1:${server.port}/v1`, api, apiKey: "fixture-key" },
      },
    }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const state = validateProviderEditorState(await (await app.request("/editor")).json());
    const response = await app.request("/editor/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "local", revision: state.revision }),
    });
    expect(response.status).toBe(409);
    const body = await response.text();
    expect(body).toContain("add models manually");
    expect(body).not.toContain("fixture-secret");
    expect(requests).toBe(failure === "missing" ? 1 : 2);
  } finally {
    await service.close();
    await server.stop(true);
  }
});

it.each([
  { api: "anthropic-messages", basePath: "", cursor: "after_id", key: "x-api-key" },
  { api: "anthropic-messages", basePath: "/v1", cursor: "after_id", key: "x-api-key" },
  { api: "anthropic-messages", basePath: "/anthropic", cursor: "after_id", key: "x-api-key" },
  { api: "google-generative-ai", basePath: "/v1beta", cursor: "pageToken", key: "x-goog-api-key" },
])("loads every $api discovery page from $basePath", async ({ api, basePath, cursor, key }) => {
  const { root, agentDir } = await fixture(false);
  const requests: { path: string; cursor: string | null; key: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const page = url.searchParams.get(cursor);
      requests.push({ path: url.pathname, cursor: page, key: request.headers.get(key) });
      if (api === "anthropic-messages")
        return Response.json(
          page
            ? { data: [{ id: "second" }], has_more: false, last_id: "second" }
            : { data: [{ id: "first" }], has_more: true, last_id: "cursor + one" },
        );
      return Response.json(
        page
          ? { models: [{ name: "models/second" }] }
          : { models: [{ name: "models/first" }], nextPageToken: "cursor + one" },
      );
    },
  });
  allowFixtureOrigin(server.url);
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        local: {
          baseUrl: `http://127.0.0.1:${server.port}${basePath}`,
          api,
          apiKey: "fixture-key",
        },
      },
    }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const state = validateProviderEditorState(await (await app.request("/editor")).json());
    const response = await app.request("/editor/discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "local", revision: state.revision }),
    });
    expect(response.status).toBe(200);
    expect(validateProviderDiscoveryResult(await response.json())).toEqual({
      models: [
        { id: "first", name: "first" },
        { id: "second", name: "second" },
      ],
    });
    const expectedPath =
      api === "anthropic-messages" && !basePath.endsWith("/v1")
        ? `${basePath}/v1/models`
        : `${basePath}/models`;
    expect(requests).toEqual([
      { path: expectedPath, cursor: null, key: "fixture-key" },
      { path: expectedPath, cursor: "cursor + one", key: "fixture-key" },
    ]);
  } finally {
    await service.close();
    await server.stop(true);
  }
});
