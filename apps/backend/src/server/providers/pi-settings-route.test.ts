import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import * as fs from "node:fs/promises";
import { readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validatePiSettingsSaveResult, validatePiSettingsState } from "contracts";
import { loadPiSetting, savePiSetting } from "../../../../web/src/settings/pi/pi-settings-api";
import { createConversation } from "../../pi/conversation/conversation";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { providerDefaultsRoute } from "./provider-defaults-route";
import { createProviderSetupService } from "./provider-setup-service";

afterEach(cleanupFixtures);

function settingsRequest(app: ReturnType<typeof providerDefaultsRoute>, body: unknown) {
  return app.request("/pi-settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

it("loads and applies a selected project's image setting", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  const path = join(cwd, ".pi", "settings.json");
  await writeFile(path, JSON.stringify({ images: { autoResize: true, extra: "keep" } }));
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  const request = (body: unknown) => settingsRequest(app, body);

  try {
    expect(await conversation.open(manager)).toBe(true);
    const target = {
      scope: "project" as const,
      project: { kind: "selected" as const, sessionId: manager.getSessionId() },
    };
    const load = { action: "load" as const, target, field: "images.blockImages" as const };
    const response = await request(load);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const state = validatePiSettingsState(await response.json());
    expect(state.effective).toMatchObject({ value: false, source: "built-in" });
    const save = {
      ...load,
      action: "save",
      revisions: state.revisions,
      projectTrust: state.projectTrust,
      value: true,
    };
    const saved = await request(save);
    expect(saved.status).toBe(200);
    expect(validatePiSettingsSaveResult(await saved.json())).toMatchObject({
      status: "saved",
      application: "applied",
    });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      images: { autoResize: true, extra: "keep", blockImages: true },
    });
    expect((await request(save)).status).toBe(409);
    expect(
      (
        await request({
          ...load,
          target: { scope: "project", project: { kind: "selected", sessionId: "other" } },
        })
      ).status,
    ).toBe(409);
    expect((await request({ ...save, field: "cacheWarming", value: "idle" })).status).toBe(400);
  } finally {
    await conversation.close();
    await service.close();
  }
});

it("applies the first project setting to the trusted selected conversation", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  await rm(join(cwd, ".pi", "extensions", "fixture.js"));
  await rmdir(join(cwd, ".pi", "extensions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  let runtime: AgentSession | undefined;
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    runtime = result?.session;
    return result;
  });
  const request = (body: unknown) => settingsRequest(app, body);

  try {
    expect(await conversation.open(manager)).toBe(true);
    const target = {
      scope: "project" as const,
      project: { kind: "selected" as const, sessionId: manager.getSessionId() },
    };
    const load = { action: "load" as const, target, field: "images.blockImages" as const };
    const state = validatePiSettingsState(await (await request(load)).json());
    expect(state.projectTrust).toBe(true);
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
    const saved = await request({
      ...load,
      action: "save",
      revisions: state.revisions,
      projectTrust: state.projectTrust,
      value: true,
    });
    expect(validatePiSettingsSaveResult(await saved.json()).application).toBe("applied");
    expect(runtime?.settingsManager.getBlockImages()).toBe(true);
    const after = validatePiSettingsState(await (await request(load)).json());
    expect(after.projectTrust).toBeNull();
    expect(after.effective).toMatchObject({ value: true, source: "project" });
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
  } finally {
    await conversation.close();
    await service.close();
    spy.mockRestore();
  }
});

it("does not apply a saved setting after the project trust decision changes", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  let runtime: AgentSession | undefined;
  const start = piSession.startPiSession;
  const sessionSpy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    runtime = result?.session;
    return result;
  });
  const request = (body: unknown) => settingsRequest(app, body);

  try {
    expect(await conversation.open(manager)).toBe(true);
    const target = {
      scope: "project" as const,
      project: { kind: "selected" as const, sessionId: manager.getSessionId() },
    };
    const load = { action: "load" as const, target, field: "images.blockImages" as const };
    const state = validatePiSettingsState(await (await request(load)).json());
    const rename = fs.rename;
    const spy = spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      trust.set(cwd, null);
    });
    try {
      const saved = await request({
        ...load,
        action: "save",
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        value: true,
      });
      expect(validatePiSettingsSaveResult(await saved.json()).application).toBe("failed");
      expect(trust.get(cwd)).toBeNull();
      expect(runtime?.settingsManager.getBlockImages()).toBe(false);
    } finally {
      spy.mockRestore();
    }
  } finally {
    await conversation.close();
    await service.close();
    sessionSpy.mockRestore();
  }
});

it("connects the frontend client to Pi settings storage and detects external edits", async () => {
  const { root, cwd, agentDir } = await fixture(false);
  const projectPath = join(cwd, ".pi", "settings.json");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ retry: { baseDelayMs: 1.5 } }));
  await writeFile(projectPath, JSON.stringify({ retry: { other: "keep" } }));
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const app = providerDefaultsRoute(service, conversation);
  const guardedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) =>
      input === "/api/settings/pi-settings"
        ? app.request("/pi-settings", init)
        : guardedFetch(input, init),
    { preconnect: guardedFetch.preconnect },
  );
  try {
    const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
    const load = { action: "load" as const, target, field: "retry.baseDelayMs" as const };
    const inherited = await loadPiSetting(load);
    expect(inherited.effective).toMatchObject({ source: "global", value: 1.5 });
    const save = {
      ...load,
      action: "save" as const,
      revisions: inherited.revisions,
      projectTrust: inherited.projectTrust,
      value: 2.5,
    };
    const rename = spyOn(fs, "rename").mockRejectedValueOnce(new Error("Fixture write failure"));
    try {
      await rejects(savePiSetting(save), { status: 503, code: "pi-settings-failed" });
    } finally {
      rename.mockRestore();
    }
    expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({ retry: { other: "keep" } });
    const afterFailure = await loadPiSetting(load);
    expect(afterFailure.revisions).toEqual(inherited.revisions);
    expect(await savePiSetting(save)).toMatchObject({ status: "saved", application: "future" });
    const saved = await loadPiSetting(load);
    expect(saved.effective).toMatchObject({ source: "project", value: 2.5 });
    expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({
      retry: { other: "keep", baseDelayMs: 2.5 },
    });
    await rejects(savePiSetting(save), {
      status: 409,
      code: "pi-settings-conflict",
    });
    expect(
      await savePiSetting({
        ...save,
        revisions: saved.revisions,
        projectTrust: saved.projectTrust,
        value: null,
      }),
    ).toMatchObject({ status: "saved" });
    expect((await loadPiSetting(load)).effective).toMatchObject({ source: "global", value: 1.5 });
    expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({ retry: { other: "keep" } });
  } finally {
    await conversation.close();
    await service.close();
  }
});
