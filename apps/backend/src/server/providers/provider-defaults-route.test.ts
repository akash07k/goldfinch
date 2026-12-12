import { afterEach, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateProviderDefaultsState } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { cleanupFixtures, fixture, windowsShortPath } from "../../pi/test-fixture";
import { providerDefaultsRoute } from "./provider-defaults-route";
import { createProviderSetupService } from "./provider-setup-service";

afterEach(cleanupFixtures);

it.skipIf(process.platform !== "win32")(
  "reports conflicting path-alias trust decisions with reconciliation guidance",
  async () => {
    const { root, cwd, agentDir } = await fixture(true, process.env.PUBLIC ?? parse(tmpdir()).root);
    const store = new ProjectTrustStore(agentDir);
    store.set(windowsShortPath(cwd), false);
    store.set(cwd, true);
    const conversation = createConversation(
      () => {},
      () => {},
    );
    const service = createProviderSetupService(root, async () => {});
    try {
      const response = await providerDefaultsRoute(service, conversation).request(
        "/provider-defaults",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "load",
            target: { scope: "project", project: { kind: "folder", cwd } },
          }),
        },
      );
      expect(response.status).toBe(409);
      expect(JSON.stringify(await response.json())).toMatch(/conflicting.*reconcile.*trust\.json/i);
    } finally {
      await conversation.close();
      await service.close();
    }
  },
);

it("edits global defaults without a session and project defaults without rebinding a session", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, false);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  const request = (body: unknown) =>
    app.request("/provider-defaults", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const global = { scope: "global" as const };
  const pair = { provider: "anthropic", model: "claude-opus-4-6" };
  try {
    const response = await request({ action: "load", target: global });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const initial = validateProviderDefaultsState(await response.json());
    expect(initial.projectCwd).toBeNull();
    expect(
      (
        await request({
          action: "save",
          target: global,
          revisions: initial.revisions,
          projectTrust: initial.projectTrust,
          pair,
          scopeChoice: "ask",
        })
      ).status,
    ).toBe(200);
    expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"))).toEqual({
      defaultProvider: pair.provider,
      defaultModel: pair.model,
    });
    expect(await conversation.open(manager)).toBe(true);
    const activeModel = conversation.snapshot().session?.model;
    const target = {
      scope: "project" as const,
      project: { kind: "selected" as const, sessionId: manager.getSessionId() },
    };
    const state = validateProviderDefaultsState(
      await (await request({ action: "load", target })).json(),
    );
    expect(state.projectCwd).toBe(cwd);
    expect(state.projectTrust).toBe(false);
    expect(state.effective?.model.value).toBe(pair.model);
    const saved = await request({
      action: "save",
      target,
      revisions: state.revisions,
      projectTrust: state.projectTrust,
      pair: { provider: "anthropic", model: "claude-sonnet-4-6" },
      scopeChoice: "ask",
    });
    expect(saved.status).toBe(200);
    expect(conversation.snapshot().session?.model).toEqual(activeModel);
    expect(trust.get(cwd)).toBe(false);
    const folder = { scope: "project", project: { kind: "folder", cwd } };
    const folderState = validateProviderDefaultsState(
      await (await request({ action: "load", target: folder })).json(),
    );
    expect(folderState.project?.model.value).toBe("claude-sonnet-4-6");
    expect(folderState.effective?.model.value).toBe(pair.model);
    const stale = await request({
      action: "save",
      target,
      revisions: state.revisions,
      projectTrust: state.projectTrust,
      pair: null,
      scopeChoice: "keep",
    });
    expect(stale.status).toBe(409);
    const changed = await request({
      action: "load",
      target: { scope: "project", project: { kind: "selected", sessionId: "other" } },
    });
    expect(changed.status).toBe(409);
  } finally {
    await conversation.close();
    await service.close();
  }
});

it("reports malformed files and refuses invalid project targets", async () => {
  const { root, agentDir } = await fixture(false);
  await writeFile(join(agentDir, "settings.json"), '{"theme":1,"theme":2}');
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  try {
    const response = await app.request("/provider-defaults", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "load", target: { scope: "global" } }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining("duplicate keys") },
    });
    const invalid = await app.request("/provider-defaults", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "load", target: { scope: "project" } }),
    });
    expect(invalid.status).toBe(400);
  } finally {
    await conversation.close();
    await service.close();
  }
});

it("uses the matching open project's extension models and does not start them for defaults", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `import { writeFileSync } from "node:fs";
     export default (pi) => {
       writeFileSync(${JSON.stringify(join(root, "extension-loaded"))}, "loaded");
       pi.registerProvider("fixture-extension", {
         baseUrl: "http://127.0.0.1:9931/v1", apiKey: "fixture-key",
         api: "openai-completions",
         models: [{ id: "local-model", name: "Local model", reasoning: false,
           input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
           contextWindow: 4096, maxTokens: 1024 }]
       });
     };`,
  );
  await writeFile(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({
      defaultProvider: "fixture-extension",
      defaultModel: "local-model",
      enabledModels: ["anthropic/claude-sonnet-4-6"],
    }),
  );
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const request = async (body: unknown) =>
    app.request("/provider-defaults", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const before = validateProviderDefaultsState(
      await (await request({ action: "load", target })).json(),
    );
    expect(before.effectiveScope).toBe("unknown");
    expect(await Bun.file(join(root, "extension-loaded")).exists()).toBe(false);
    const pair = { provider: "fixture-extension", model: "local-model" };
    const save = {
      action: "save",
      target,
      revisions: before.revisions,
      projectTrust: before.projectTrust,
      pair,
    };
    expect(await (await request({ ...save, scopeChoice: "ask" })).json()).toEqual({
      status: "scope-unavailable",
    });
    expect(await conversation.open(manager)).toBe(true);
    const after = validateProviderDefaultsState(
      await (await request({ action: "load", target })).json(),
    );
    expect(after.effectiveScope).toBe("excluded");
    expect(after.models).toContainEqual({
      provider: pair.provider,
      id: pair.model,
      name: "Local model",
      available: true,
    });
    const otherCwd = join(root, "other-project");
    await mkdir(join(otherCwd, ".pi"), { recursive: true });
    await writeFile(
      join(otherCwd, ".pi", "settings.json"),
      JSON.stringify({
        defaultProvider: pair.provider,
        defaultModel: pair.model,
        enabledModels: ["anthropic/claude-sonnet-4-6"],
      }),
    );
    const other = { scope: "project", project: { kind: "folder", cwd: otherCwd } };
    const otherState = validateProviderDefaultsState(
      await (await request({ action: "load", target: other })).json(),
    );
    expect(otherState.modelContext).toBe("setup");
    expect(otherState.effectiveScope).toBe("unknown");
    expect(otherState.models.some((model) => model.provider === pair.provider)).toBe(false);
    expect(await (await request({ ...save, scopeChoice: "ask" })).json()).toEqual({
      status: "scope-confirmation-required",
    });
    expect(await (await request({ ...save, scopeChoice: "include" })).json()).toEqual({
      status: "saved",
    });
    expect(JSON.parse(await readFile(join(cwd, ".pi", "settings.json"), "utf8"))).toMatchObject({
      enabledModels: ["anthropic/claude-sonnet-4-6", "fixture-extension/local-model"],
    });
  } finally {
    await conversation.close();
    await service.close();
  }
});
