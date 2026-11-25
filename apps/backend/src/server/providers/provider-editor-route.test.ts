import { afterEach, expect, it, spyOn } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateProviderEditorState, validateProviderSetupState } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { providerSetupRoute } from "./provider-setup-route";
import { createProviderSetupService } from "./provider-setup-service";

afterEach(cleanupFixtures);

it("makes a malformed provider definition discoverable when Pi cannot register it", async () => {
  const { root, agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(
    path,
    JSON.stringify({
      providers: {
        broken: 42,
        other: { baseUrl: "http://127.0.0.1:1234/v1", api: "openai-completions" },
      },
    }),
  );
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({ broken: { type: "api_key", key: "fixture-secret" } }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const setup = validateProviderSetupState(await (await app.request("/")).json());
    expect(setup.providers).toContainEqual(
      expect.objectContaining({
        id: "broken",
        hasDefinition: true,
        status: expect.objectContaining({ source: "stored" }),
      }),
    );
    const logout = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "logout", provider: "broken" }),
    });
    expect(logout.status).toBe(200);
    const deadline = Date.now() + 5000;
    const runningSetup = await service.get();
    while (runningSetup.snapshot()?.status === "working" && Date.now() < deadline)
      await Bun.sleep(5);
    expect(runningSetup.snapshot()?.status).not.toBe("working");
    expect(JSON.parse(await readFile(join(agentDir, "auth.json"), "utf8")).broken).toBeUndefined();
  } finally {
    await service.close();
  }
});

it("shows and removes an externally added credential even before Pi's status refreshes", async () => {
  const { root, agentDir } = await fixture(false);
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const setup = await service.get();
    await writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({ orphan: { type: "api_key", key: "fixture-secret" } }),
    );
    const overview = validateProviderSetupState(await (await app.request("/")).json());
    expect(overview.providers.find((item) => item.id === "orphan")).toMatchObject({
      unregistered: true,
      status: { configured: false, source: "stored" },
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "logout", provider: "orphan" }),
    });
    expect(response.status).toBe(200);
    const deadline = Date.now() + 5000;
    while (setup.snapshot()?.status === "working" && Date.now() < deadline) await Bun.sleep(5);
    expect(setup.snapshot()?.status).toBe("complete");
    expect(JSON.parse(await readFile(join(agentDir, "auth.json"), "utf8"))).toEqual({});
  } finally {
    await service.close();
  }
});

it("reports credential-list failures without hiding registered providers", async () => {
  const { root } = await fixture(false);
  const service = createProviderSetupService(root, async () => {});
  try {
    const setup = await service.get();
    const list = spyOn(setup, "credentialIds").mockRejectedValue(new Error("fixture failure"));
    try {
      const state = validateProviderSetupState(
        await (await providerSetupRoute(service).request("/")).json(),
      );
      expect(state.configurationError).toContain("Cannot read Pi stored credentials");
      expect(state.providers.some((provider) => provider.id === "anthropic")).toBe(true);
    } finally {
      list.mockRestore();
    }
  } finally {
    await service.close();
  }
});

it("reports an empty provider ID without hiding other providers and can remove a spaced ID", async () => {
  const { root, agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(path, '{"providers":{"":42," spaced ":42}}');
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({ "": { type: "api_key", key: "fixture-secret" } }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const response = await app.request("/");
    expect(response.status).toBe(200);
    const state = validateProviderSetupState(await response.json());
    expect(state.configurationError).toContain("empty provider ID");
    expect(state.configurationError).toContain("models.json");
    expect(state.configurationError).toContain("auth.json");
    expect(state.providers.some((provider) => provider.id === " spaced ")).toBe(true);
    const snapshot = validateProviderEditorState(await (await app.request("/editor")).json());
    const removed = await app.request("/editor", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "remove-provider",
        provider: " spaced ",
        revision: snapshot.revision,
        removeCredential: false,
      }),
    });
    expect(removed.status).toBe(409);
    expect(await removed.text()).toContain("saved, but model refresh failed");
    expect(JSON.parse(await readFile(path, "utf8")).providers).toEqual({ "": 42 });
  } finally {
    await service.close();
  }
});

it("removes a malformed definition while preserving other definitions and its separate credential", async () => {
  const { root, agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(path, '{"providers":{"broken":42,"other":{"apiKey":"other"}}}');
  const auth = '{"broken":{"type":"api_key","key":"fixture-secret"}}';
  await writeFile(join(agentDir, "auth.json"), auth);
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const response = await app.request("/editor");
    expect(response.status).toBe(200);
    const snapshot = validateProviderEditorState(await response.json());
    expect(snapshot.refreshError).toContain("Cannot refresh Pi");
    const unsafe = await app.request("/editor", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "save-provider",
        provider: "new-provider",
        revision: snapshot.revision,
        create: true,
        collisionConfirmed: false,
        fields: { baseUrl: "http://127.0.0.1:1234/v1", api: "openai-completions" },
      }),
    });
    expect(unsafe.status).toBe(409);
    const removed = await app.request("/editor", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "remove-provider",
        provider: "broken",
        revision: snapshot.revision,
        removeCredential: false,
      }),
    });
    expect(removed.status).toBe(200);
    expect(JSON.parse(await readFile(path, "utf8")).providers).toEqual({
      other: { apiKey: "other" },
    });
    expect(await readFile(join(agentDir, "auth.json"), "utf8")).toBe(auth);
    const remaining = validateProviderSetupState(await (await app.request("/")).json());
    expect(remaining.providers.find((provider) => provider.id === "broken")).toMatchObject({
      hasDefinition: false,
      unregistered: true,
      status: { source: "stored" },
    });
    const logout = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "logout", provider: "broken" }),
    });
    expect(logout.status).toBe(200);
    const runningSetup = await service.get();
    const deadline = Date.now() + 5000;
    while (runningSetup.snapshot()?.status === "working" && Date.now() < deadline)
      await Bun.sleep(5);
    expect(runningSetup.snapshot()?.status).toBe("complete");
    expect(JSON.parse(await readFile(join(agentDir, "auth.json"), "utf8"))).toEqual({});
    const after = validateProviderSetupState(await (await app.request("/")).json());
    expect(after.providers.some((provider) => provider.id === "broken")).toBe(false);
    expect(
      (
        await app.request("/", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "logout", provider: "missing" }),
        })
      ).status,
    ).toBe(409);
  } finally {
    await service.close();
  }
});

it("removes the selected malformed definition and credential without removing other credentials", async () => {
  const { root, agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(path, '{"providers":{"broken":42}}');
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      broken: { type: "api_key", key: "fixture-secret" },
      other: { type: "api_key", key: "other-secret" },
    }),
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const snapshot = validateProviderEditorState(await (await app.request("/editor")).json());
    const removed = await app.request("/editor", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "remove-provider",
        provider: "broken",
        revision: snapshot.revision,
        removeCredential: true,
      }),
    });
    expect(removed.status).toBe(200);
    expect(JSON.parse(await readFile(path, "utf8")).providers).toEqual({});
    expect(JSON.parse(await readFile(join(agentDir, "auth.json"), "utf8"))).toEqual({
      other: { type: "api_key", key: "other-secret" },
    });
  } finally {
    await service.close();
  }
});

it("refuses a malformed definition removal that would discard a comment", async () => {
  const { root, agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  const contents = '{ "providers": { "broken": { /* keep this */ "models": 42 } } }';
  await writeFile(path, contents);
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  try {
    const response = await app.request("/editor");
    expect(response.status).toBe(200);
    const snapshot = validateProviderEditorState(await response.json());
    const removed = await app.request("/editor", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "remove-provider",
        provider: "broken",
        revision: snapshot.revision,
        removeCredential: false,
      }),
    });
    expect(removed.status).toBe(409);
    expect(await removed.text()).toContain("comment");
    expect(await readFile(path, "utf8")).toBe(contents);
  } finally {
    await service.close();
  }
});

it("edits isolated Pi configuration and reports conflicts through the provider route", async () => {
  const { root, agentDir } = await fixture(false);
  const service = createProviderSetupService(root, async () => {});
  const app = providerSetupRoute(service);
  const request = (body?: unknown) =>
    app.request(
      "http://127.0.0.1/editor",
      body === undefined
        ? undefined
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    );
  try {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { revision } = validateProviderEditorState(await response.json());
    const action = {
      type: "save-provider",
      revision,
      provider: "local",
      create: true,
      collisionConfirmed: false,
      fields: {
        baseUrl: "http://127.0.0.1:1234/v1",
        api: "openai-completions",
        apiKey: "fixture-secret",
      },
    };
    const invalid = await request({ ...action, unexpected: "fixture-secret" });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain("fixture-secret");
    const saved = await request(action);
    expect(saved.status).toBe(200);
    const path = join(agentDir, "models.json");
    expect(JSON.parse(await readFile(path, "utf8")).providers.local.apiKey).toBe("fixture-secret");

    const loaded = await request();
    const snapshot = validateProviderEditorState(await loaded.json());
    const external = '{"providers":{"external":{}}}';
    await writeFile(path, external);
    const conflict = await request({ ...action, revision: snapshot.revision });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "provider-editor-conflict" } });
    expect(await readFile(path, "utf8")).toBe(external);
    await writeFile(
      path,
      JSON.stringify({
        providers: {
          external: {
            baseUrl: "http://127.0.0.1:1234/v1",
            api: "openai-completions",
            apiKey: "EMPTY",
            models: [{ id: "external-model" }],
          },
        },
      }),
    );
    const refreshed = await request();
    const body = validateProviderEditorState(await refreshed.json());
    expect(body.models).toContainEqual(
      expect.objectContaining({ provider: "external", id: "external-model" }),
    );
  } finally {
    await service.close();
  }
});
