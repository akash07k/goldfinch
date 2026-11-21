import { afterEach, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../../../test-fixture";
import { resolveProviderDefaults } from "./provider-defaults-values";

afterEach(cleanupFixtures);

it("reports mixed defaults and inherited scope using Pi's trusted project precedence", async () => {
  const { cwd, agentDir } = await fixture(false);
  const global = {
    defaultProvider: "global-provider",
    defaultModel: "global-model",
    enabledModels: ["global-provider/*"],
  };
  const project = { defaultModel: "project-model" };
  await writeFile(join(agentDir, "settings.json"), JSON.stringify(global));
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify(project));
  const actual = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
  const resolved = resolveProviderDefaults(global, project, true);
  expect(actual.getDefaultProvider()).toBe("global-provider");
  expect(actual.getDefaultModel()).toBe("project-model");
  expect(actual.getEnabledModels()).toEqual(["global-provider/*"]);
  expect(resolved.effective).toEqual({
    provider: { value: "global-provider", source: "global", invalid: false },
    model: { value: "project-model", source: "project", invalid: false },
  });
  expect(resolved.enabledModels).toEqual({
    value: ["global-provider/*"],
    source: "global",
    invalid: false,
  });
});

it("does not treat an untrusted or undecided project override as an effective default", () => {
  const global = { defaultProvider: "global" };
  const project = { defaultProvider: "project", defaultModel: "model" };
  expect(resolveProviderDefaults(global, project, false).effective).toEqual({
    provider: { value: "global", source: "global", invalid: false },
    model: { value: null, source: "none", invalid: false },
  });
  const undecided = resolveProviderDefaults(global, project, null);
  expect(undecided.effective).toBeNull();
  expect(undecided.project).toEqual({
    provider: { value: "project", source: "project", invalid: false },
    model: { value: "model", source: "project", invalid: false },
  });
});

it("reports invalid overrides instead of substituting inherited values", () => {
  const state = resolveProviderDefaults(
    { defaultProvider: "global", defaultModel: "model", enabledModels: ["global/*"] },
    { defaultProvider: null, enabledModels: "not-an-array" },
    true,
  );
  expect(state.effective?.provider).toEqual({ value: null, source: "project", invalid: true });
  expect(state.enabledModels).toEqual({ value: null, source: "project", invalid: true });
});
