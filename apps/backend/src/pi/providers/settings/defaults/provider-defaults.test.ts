import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { ModelRuntime, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { ProviderDefaultsRequest } from "contracts";
import { createProviderDefaults } from "./provider-defaults";
import { cleanupFixtures, fixture, windowsShortPath } from "../../../test-fixture";
import { resolveProjectTrust } from "../../../sessions/trust";

afterEach(cleanupFixtures);

it.skipIf(process.platform !== "win32")(
  "loads saved trust decisions through a Windows short path",
  async () => {
    const { cwd, agentDir } = await fixture(true, process.env.PUBLIC ?? parse(tmpdir()).root);
    const short = windowsShortPath(cwd);
    const store = new ProjectTrustStore(agentDir);
    const defaults = createProviderDefaults(
      await ModelRuntime.create({ allowModelNetwork: false }),
      agentDir,
    );
    const target = { scope: "project" as const, project: { kind: "folder" as const, cwd: short } };
    for (const trusted of [true, false]) {
      store.set(cwd, trusted);
      expect((await defaults.load(target, short)).projectTrust).toBe(trusted);
    }
  },
);

it.each(["always", "never"] as const)(
  "uses Pi's %s default trust policy without treating it as a saved decision",
  async (policy) => {
    const { agentDir, cwd } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProjectTrust: policy,
        defaultProvider: "global",
        defaultModel: "global-model",
        enabledModels: ["global/*"],
      }),
    );
    await writeFile(
      join(cwd, ".pi", "settings.json"),
      JSON.stringify({ defaultModel: "project-model", enabledModels: ["project/*"] }),
    );
    const runtime = await ModelRuntime.create({ allowModelNetwork: false });
    const defaults = createProviderDefaults(runtime, agentDir);
    const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
    const state = await defaults.load(target, cwd, {
      runtime,
      projectTrusted: policy !== "always",
      assertValid: () => {},
    });
    expect(state.projectTrust).toBeNull();
    expect(state.automaticTrustPolicy).toBe(policy);
    expect(await resolveProjectTrust(cwd, agentDir, async () => undefined)).toBe(
      policy === "always",
    );
    expect(state.effective?.model.value).toBe(
      policy === "always" ? "project-model" : "global-model",
    );
    expect(state.enabledModels?.value).toEqual(policy === "always" ? ["project/*"] : ["global/*"]);
    expect(state.effectiveScope).toBe("unknown");
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProjectTrust: policy === "always" ? "never" : "always" }),
    );
    await rejects(
      defaults.save(
        {
          action: "save",
          target,
          revisions: state.revisions,
          projectTrust: state.projectTrust,
          pair: null,
          scopeChoice: "keep",
        },
        cwd,
        () => {},
      ),
      /changed outside/,
    );
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProjectTrust: policy,
        defaultProvider: "global",
        defaultModel: "global-model",
        enabledModels: ["global/*"],
      }),
    );
    new ProjectTrustStore(agentDir).set(cwd, policy !== "always");
    const saved = await defaults.load(target, cwd);
    expect(saved.projectTrust).toBe(policy !== "always");
    expect(saved.automaticTrustPolicy).toBeNull();
    expect(saved.effective?.model.value).toBe(
      policy === "always" ? "global-model" : "project-model",
    );
  },
);

it("does not apply the automatic policy when the project has no protected resources", async () => {
  const { root, agentDir } = await fixture();
  const cwd = join(root, "empty-project");
  await mkdir(cwd);
  await writeFile(join(agentDir, "settings.json"), '{"defaultProjectTrust":"never"}');
  const defaults = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  );
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const state = await defaults.load(target, cwd);
  expect(state.projectTrust).toBe(true);
  expect(state.automaticTrustPolicy).toBeNull();
});

it("reports project trust and preserves both scopes when the user declines a scope change", async () => {
  const { agentDir, cwd } = await fixture();
  const globalPath = join(agentDir, "settings.json");
  const projectPath = join(cwd, ".pi", "settings.json");
  const global = {
    defaultProvider: "anthropic",
    defaultModel: "claude-sonnet-4-6",
    enabledModels: ["anthropic/claude-sonnet-4-6:high"],
  };
  await writeFile(globalPath, JSON.stringify(global));
  await writeFile(projectPath, JSON.stringify({ defaultModel: "claude-opus-4-6", theme: "dark" }));
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const defaults = createProviderDefaults(runtime, agentDir);
  const context = { runtime, projectTrusted: true, assertValid: () => {} };
  const project = { kind: "folder" as const, cwd };
  const target = { scope: "project" as const, project };
  const state = await defaults.load(target, cwd, context);
  expect(state.projectTrust).toBeNull();
  expect(state.effective).toBeNull();
  expect(state.effectiveIfTrusted).toMatchObject({
    provider: { value: "anthropic", source: "global" },
    model: { value: "claude-opus-4-6", source: "project" },
  });
  expect(state.effectiveScopeIfTrusted).toBe("excluded");
  const request: Extract<ProviderDefaultsRequest, { action: "save" }> = {
    action: "save",
    target,
    revisions: state.revisions,
    projectTrust: state.projectTrust,
    pair: { provider: "anthropic", model: "claude-opus-4-6" },
    scopeChoice: "ask",
  };
  expect(await defaults.save(request, cwd, () => {}, context)).toEqual({
    status: "scope-confirmation-required",
  });
  expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({
    defaultModel: "claude-opus-4-6",
    theme: "dark",
  });
  expect(await defaults.save({ ...request, scopeChoice: "keep" }, cwd, () => {}, context)).toEqual({
    status: "saved",
  });
  expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-4-6",
    theme: "dark",
  });
  expect(JSON.parse(await readFile(globalPath, "utf8"))).toEqual(global);
  expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
});

it("assesses the untrusted default independently when trust is undecided", async () => {
  const { agentDir, cwd } = await fixture();
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "anthropic",
      defaultModel: "claude-opus-4-6",
      enabledModels: ["anthropic/claude-sonnet-4-6"],
    }),
  );
  await writeFile(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ defaultModel: "claude-sonnet-4-6" }),
  );
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const defaults = createProviderDefaults(runtime, agentDir);
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const context = { runtime, projectTrusted: true, assertValid: () => {} };
  const state = await defaults.load(target, cwd, context);
  expect(state.projectTrust).toBeNull();
  expect(state.effectiveScopeIfTrusted).toBe("included");
  expect(state.effectiveScopeIfUntrusted).toBe("unknown");
  const untrusted = await defaults.load(target, cwd, { ...context, projectTrusted: false });
  expect(untrusted.effectiveScopeIfTrusted).toBe("unknown");
  expect(untrusted.effectiveScopeIfUntrusted).toBe("excluded");
});

it("updates only the selected project scope and detects inherited changes before saving", async () => {
  const { agentDir, cwd } = await fixture();
  const globalPath = join(agentDir, "settings.json");
  const projectPath = join(cwd, ".pi", "settings.json");
  await writeFile(globalPath, '{"enabledModels":["anthropic/claude-sonnet-4-6:high"]}');
  new ProjectTrustStore(agentDir).set(cwd, true);
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const defaults = createProviderDefaults(runtime, agentDir);
  const context = { runtime, projectTrusted: true, assertValid: () => {} };
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const state = await defaults.load(target, cwd, context);
  const request: Extract<ProviderDefaultsRequest, { action: "save" }> = {
    action: "save",
    target,
    revisions: state.revisions,
    projectTrust: state.projectTrust,
    pair: { provider: "anthropic", model: "claude-opus-4-6" },
    scopeChoice: "include",
  };
  await rejects(
    defaults.save(
      { ...request, scopeChoice: "keep" },
      cwd,
      () => {
        throw new Error("Selection changed");
      },
      context,
    ),
    /Selection changed/,
  );
  expect((await defaults.load(target, cwd, context)).project?.provider.source).toBe("none");
  await writeFile(globalPath, '{"enabledModels":["anthropic/*"]}');
  await rejects(
    defaults.save(request, cwd, () => {}, context),
    /changed outside/,
  );
  expect((await defaults.load(target, cwd, context)).project?.provider.source).toBe("none");
  const current = await defaults.load(target, cwd, context);
  await writeFile(globalPath, '{"enabledModels":["anthropic/claude-sonnet-4-6:high"]}');
  const reloaded = await defaults.load(target, cwd, context);
  expect(current.revisions.global).not.toBe(reloaded.revisions.global);
  expect(
    await defaults.save({ ...request, revisions: reloaded.revisions }, cwd, () => {}, context),
  ).toEqual({ status: "saved" });
  expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-4-6",
    enabledModels: ["anthropic/claude-sonnet-4-6:high", "anthropic/claude-opus-4-6"],
  });

  expect(JSON.parse(await readFile(globalPath, "utf8"))).toEqual({
    enabledModels: ["anthropic/claude-sonnet-4-6:high"],
  });
  const saved = await defaults.load(target, cwd, context);
  await defaults.save(
    { ...request, revisions: saved.revisions, pair: null, scopeChoice: "keep" },
    cwd,
    () => {},
    context,
  );
  expect(JSON.parse(await readFile(projectPath, "utf8"))).toEqual({
    enabledModels: ["anthropic/claude-sonnet-4-6:high", "anthropic/claude-opus-4-6"],
  });
});

it("refuses to modify both scopes through a shared settings-file link", async () => {
  const { agentDir, cwd } = await fixture();
  const globalPath = join(agentDir, "settings.json");
  await writeFile(globalPath, '{"theme":"dark"}');
  await symlink(globalPath, join(cwd, ".pi", "settings.json"), "file");
  const defaults = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  );
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const state = await defaults.load(target, cwd);
  await rejects(
    defaults.save(
      {
        action: "save",
        target,
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        pair: { provider: "anthropic", model: "claude-opus-4-6" },
        scopeChoice: "keep",
      },
      cwd,
      () => {},
    ),
    /same file/,
  );
  expect(JSON.parse(await readFile(globalPath, "utf8"))).toEqual({ theme: "dark" });
});

it("requires a warned save when the project model context is missing or untrusted", async () => {
  const { agentDir, cwd } = await fixture();
  const path = join(cwd, ".pi", "settings.json");
  await writeFile(path, JSON.stringify({ enabledModels: ["anthropic/claude-sonnet-4-6"] }));
  new ProjectTrustStore(agentDir).set(cwd, false);
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const defaults = createProviderDefaults(runtime, agentDir);
  const target = { scope: "project" as const, project: { kind: "folder" as const, cwd } };
  const context = { runtime, projectTrusted: false, assertValid: () => {} };
  const state = await defaults.load(target, cwd, context);
  const request: Extract<ProviderDefaultsRequest, { action: "save" }> = {
    action: "save",
    target,
    revisions: state.revisions,
    projectTrust: state.projectTrust,
    pair: { provider: "anthropic", model: "claude-opus-4-6" },
    scopeChoice: "ask",
  };
  expect(await defaults.save(request, cwd, () => {}, context)).toEqual({
    status: "scope-unavailable",
  });
  await rejects(
    defaults.save({ ...request, scopeChoice: "include" }, cwd, () => {}, context),
    /scope changed/,
  );
  expect(await defaults.save({ ...request, scopeChoice: "keep" }, cwd, () => {}, context)).toEqual({
    status: "saved",
  });
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
    defaultProvider: "anthropic",
    defaultModel: "claude-opus-4-6",
    enabledModels: ["anthropic/claude-sonnet-4-6"],
  });
});
