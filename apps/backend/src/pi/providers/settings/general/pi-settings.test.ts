import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validatePiSettingsRequest, type PiSettingsRequest } from "contracts";
import { createProviderDefaults } from "../defaults/provider-defaults";
import { cleanupFixtures, fixture } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("saves and clears per-model settings without changing unrelated values or scopes", async () => {
  const { agentDir, cwd } = await fixture(false);
  const globalPath = join(agentDir, "settings.json");
  const projectPath = join(cwd, ".pi", "settings.json");
  await writeFile(
    globalPath,
    JSON.stringify({ compaction: { reserveTokens: 100 }, theme: "dark" }),
  );
  await writeFile(projectPath, JSON.stringify({ compaction: { extra: "keep" } }));
  new ProjectTrustStore(agentDir).set(cwd, true);
  const defaults = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  );
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const load = {
    action: "load" as const,
    target,
    field: "compaction.model.reserveTokens" as const,
    model: "local/a",
  };
  const before = await defaults.settings.load(load, cwd);
  const save: Extract<PiSettingsRequest, { action: "save" }> = {
    ...load,
    action: "save",
    revisions: before.revisions,
    projectTrust: before.projectTrust,
    value: 40,
  };
  expect(await defaults.settings.save(save, cwd, () => {})).toMatchObject({
    status: "saved",
    application: "future",
  });
  expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({
    compaction: { extra: "keep", modelOverrides: { "local/a": { reserveTokens: 40 } } },
  });
  await rejects(
    defaults.settings.save(save, cwd, () => {}),
    /changed outside/,
  );
  const after = await defaults.settings.load(load, cwd);
  expect(after.effective).toMatchObject({ source: "project", value: 40 });
  await defaults.settings.save({ ...save, revisions: after.revisions, value: null }, cwd, () => {});
  expect((await defaults.settings.load(load, cwd)).effective).toMatchObject({
    source: "global",
    value: 100,
  });
  expect(JSON.parse(await readFile(globalPath, "utf8"))).toEqual({
    compaction: { reserveTokens: 100 },
    theme: "dark",
  });
});

it("clears legacy alternatives without discarding unrelated nested settings", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "settings.json");
  await writeFile(
    path,
    JSON.stringify({
      steeringMode: "one-at-a-time",
      queueMode: "all",
      skills: { customDirectories: ["old"], enableSkillCommands: false, other: "keep" },
    }),
  );
  const settings = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  ).settings;
  const target = { scope: "global" as const };
  for (const field of ["steeringMode", "skills", "enableSkillCommands"] as const) {
    const state = await settings.load({ action: "load", target, field }, undefined);
    await settings.save(
      {
        action: "save",
        target,
        field,
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        value: null,
      },
      undefined,
      () => {},
    );
  }
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ skills: { other: "keep" } });
  const state = await settings.load({ action: "load", target, field: "steeringMode" }, undefined);
  expect(state.effective).toMatchObject({ source: "built-in", value: "one-at-a-time" });
});

it.each([
  {
    field: "steeringMode" as const,
    legacy: { queueMode: "all" },
    value: "all",
    remaining: { theme: "dark" },
  },
  {
    field: "transport" as const,
    legacy: { websockets: true },
    value: "websocket",
    remaining: { theme: "dark" },
  },
  {
    field: "retry.provider.maxRetryDelayMs" as const,
    legacy: { retry: { maxDelayMs: 2500, keep: true } },
    value: 2500,
    remaining: { retry: { keep: true }, theme: "dark" },
  },
])("loads and clears a legacy-only $field setting", async ({ field, legacy, value, remaining }) => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "settings.json");
  await writeFile(path, JSON.stringify({ ...legacy, theme: "dark" }));
  const settings = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  ).settings;
  const target = { scope: "global" as const };
  const load = { action: "load" as const, target, field };
  const before = await settings.load(load, undefined);
  expect(before.global).toEqual({ present: true, invalid: false, value });
  await settings.save(
    {
      ...load,
      action: "save",
      revisions: before.revisions,
      projectTrust: before.projectTrust,
      value: null,
    },
    undefined,
    () => {},
  );
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(remaining);
  expect((await settings.load(load, undefined)).global.present).toBe(false);
});

it("round-trips representative settings from every group without changing unrelated data", async () => {
  const { agentDir, cwd } = await fixture(false);
  const globalPath = join(agentDir, "settings.json");
  const projectPath = join(cwd, ".pi", "settings.json");
  await writeFile(globalPath, JSON.stringify({ unrelated: { keep: true } }));
  await writeFile(projectPath, JSON.stringify({ unrelated: { keep: true } }));
  new ProjectTrustStore(agentDir).set(cwd, true);
  const settings = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  ).settings;
  const project = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const global = { scope: "global" as const };
  const cases = [
    { field: "compaction.model.keepRecentTokens", model: "local/model", value: 42 },
    { field: "followUpMode", value: "all" },
    { field: "transport", value: "websocket" },
    { field: "cacheWarming", value: "streaming", globalOnly: true },
    { field: "images.autoResize", value: false },
    { field: "modelThinkingLevels", model: "local/model", value: "high" },
    { field: "retry.provider.maxRetryDelayMs", value: 2.5 },
    { field: "defaultTools", value: ["-bash", "+edit"] },
    { field: "branchSummary.reserveTokens", value: 80 },
    { field: "skills", value: ["custom", "-excluded"] },
  ];
  for (const { globalOnly, ...change } of cases) {
    const target = globalOnly ? global : project;
    const load = validatePiSettingsRequest({
      action: "load",
      target,
      field: change.field,
      ...("model" in change ? { model: change.model } : {}),
    });
    if (load.action !== "load") throw new Error("Expected a load request");
    const before = await settings.load(load, globalOnly ? undefined : cwd);
    const save = validatePiSettingsRequest({
      ...load,
      action: "save",
      revisions: before.revisions,
      projectTrust: before.projectTrust,
      value: change.value,
    });
    if (save.action !== "save") throw new Error("Expected a save request");
    await settings.save(save, globalOnly ? undefined : cwd, () => {});
    const saved = await settings.load(load, globalOnly ? undefined : cwd);
    expect(globalOnly ? saved.global.value : saved.project?.value).toEqual(change.value);
    await settings.save(
      { ...save, revisions: saved.revisions, value: null },
      globalOnly ? undefined : cwd,
      () => {},
    );
    const cleared = await settings.load(load, globalOnly ? undefined : cwd);
    expect(globalOnly ? cleared.global.present : cleared.project?.present).toBe(false);
  }
  expect(JSON.parse(await readFile(globalPath, "utf8"))).toMatchObject({
    unrelated: { keep: true },
  });
  expect(JSON.parse(await readFile(projectPath, "utf8"))).toMatchObject({
    unrelated: { keep: true },
  });
});

it("refuses a stale selection or changed trust without writing", async () => {
  const { agentDir, cwd } = await fixture(false);
  const path = join(cwd, ".pi", "settings.json");
  await writeFile(path, "{}");
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, true);
  const settings = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  ).settings;
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const state = await settings.load({ action: "load", target, field: "images.blockImages" }, cwd);
  const save: Extract<PiSettingsRequest, { action: "save" }> = {
    action: "save",
    target,
    field: "images.blockImages",
    revisions: state.revisions,
    projectTrust: state.projectTrust,
    value: true,
  };
  await rejects(
    settings.save(save, cwd, () => {
      throw new Error("Selection changed");
    }),
    /Selection changed/,
  );
  trust.set(cwd, false);
  await rejects(
    settings.save(save, cwd, () => {}),
    /trust changed/,
  );
  expect(await readFile(path, "utf8")).toBe("{}");
});

it("detects removal of a saved trust decision even when effective trust is unchanged", async () => {
  const { agentDir, cwd } = await fixture(false);
  await rm(join(cwd, ".pi", "extensions", "fixture.js"));
  await rmdir(join(cwd, ".pi", "extensions"));
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, true);
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const settings = createProviderDefaults(runtime, agentDir).settings;
  const target = {
    scope: "project" as const,
    project: { kind: "selected" as const, sessionId: "selected" },
  };
  const load = { action: "load" as const, target, field: "images.blockImages" as const };
  const context = { runtime, projectTrusted: true, assertValid: () => {} };
  const state = await settings.load(load, cwd, context);
  await rejects(
    settings.save(
      {
        ...load,
        action: "save",
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        value: true,
      },
      cwd,
      () => trust.set(cwd, null),
      context,
    ),
    /project trust changed/,
  );
  await rejects(readFile(join(cwd, ".pi", "settings.json")), { code: "ENOENT" });
});

it("uses session trust rather than saved trust when applying project settings", async () => {
  const { agentDir, cwd, manager } = await fixture(false);
  const path = join(cwd, ".pi", "settings.json");
  await writeFile(path, JSON.stringify({ steeringMode: "one-at-a-time" }));
  new ProjectTrustStore(agentDir).set(cwd, false);
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const settings = createProviderDefaults(runtime, agentDir).settings;
  const target = {
    scope: "project" as const,
    project: { kind: "selected" as const, sessionId: manager.getSessionId() },
  };
  const load = { action: "load" as const, target, field: "steeringMode" as const };
  const applied: string[] = [];
  const context = {
    runtime,
    projectTrusted: false,
    assertValid: () => {},
    applyQueueMode: (_field: "steeringMode" | "followUpMode", mode: string) => {
      applied.push(mode);
      return true;
    },
  };
  const before = await settings.load(load, cwd, context);
  const save = {
    ...load,
    action: "save" as const,
    revisions: before.revisions,
    projectTrust: before.projectTrust,
    value: "all",
  };
  expect((await settings.save(save, cwd, () => {}, context)).application).toBe("future");
  expect(applied).toEqual([]);
  const trusted = { ...context, projectTrusted: true };
  const after = await settings.load(load, cwd, trusted);
  expect(after.projectTrust).toBe(false);
  expect(after.effective).toMatchObject({ source: "project", value: "all" });
  expect(
    (await settings.save({ ...save, revisions: after.revisions }, cwd, () => {}, trusted))
      .application,
  ).toBe("applied");
  expect(applied).toEqual(["all"]);
});

it("reports an application failure without undoing a successful save", async () => {
  const { agentDir, cwd, manager } = await fixture(false);
  const path = join(cwd, ".pi", "settings.json");
  await writeFile(path, "{}");
  new ProjectTrustStore(agentDir).set(cwd, true);
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const settings = createProviderDefaults(runtime, agentDir).settings;
  const target = {
    scope: "project" as const,
    project: { kind: "selected" as const, sessionId: manager.getSessionId() },
  };
  const load = { action: "load" as const, target, field: "steeringMode" as const };
  const context = {
    runtime,
    projectTrusted: true,
    assertValid: () => {},
    applyQueueMode: () => {
      throw new Error("Cannot apply");
    },
  };
  const state = await settings.load(load, cwd, context);
  const result = await settings.save(
    {
      ...load,
      action: "save",
      revisions: state.revisions,
      projectTrust: state.projectTrust,
      value: "all",
    },
    cwd,
    () => {},
    context,
  );
  expect(result.application).toBe("failed");
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ steeringMode: "all" });
});
