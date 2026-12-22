import { describe, expect, it } from "vite-plus/test";
import {
  validateProviderDefaultsRequest,
  validateProviderDefaultsSaveResult,
  validateProviderDefaultsState,
} from "./provider-defaults.js";

describe("provider defaults requests", () => {
  it("accepts a global target without a conversation and project targets with explicit identities", () => {
    expect(
      validateProviderDefaultsRequest({ action: "load", target: { scope: "global" } }),
    ).toEqual({
      action: "load",
      target: { scope: "global" },
    });
    expect(
      validateProviderDefaultsRequest({
        action: "load",
        target: { scope: "project", project: { kind: "folder", cwd: "C:\\project" } },
      }).target.scope,
    ).toBe("project");
    expect(() =>
      validateProviderDefaultsRequest({ action: "load", target: { scope: "project" } }),
    ).toThrow();
    expect(() =>
      validateProviderDefaultsRequest({
        action: "load",
        target: { scope: "project", project: { kind: "selected" } },
      }),
    ).toThrow();
  });

  it("requires a complete pair and rejects unknown response outcomes", () => {
    const save = {
      action: "save",
      target: { scope: "global" },
      revisions: { global: "revision", project: null },
      projectTrust: null,
      pair: { provider: "local", model: "model" },
      scopeChoice: "include",
    };
    expect(validateProviderDefaultsRequest(save)).toEqual(save);
    expect(() =>
      validateProviderDefaultsRequest({
        action: "save",
        target: { scope: "global" },
        revisions: { global: "revision", project: null },
        projectTrust: null,
        pair: { provider: "local", model: "" },
        scopeChoice: "ask",
      }),
    ).toThrow();
    expect(() => validateProviderDefaultsSaveResult({ status: "maybe" })).toThrow();
    expect(validateProviderDefaultsSaveResult({ status: "saved" })).toEqual({ status: "saved" });
    expect(validateProviderDefaultsSaveResult({ status: "scope-confirmation-required" })).toEqual({
      status: "scope-confirmation-required",
    });
  });

  it("validates a complete global defaults state", () => {
    const resolved = {
      provider: { value: "local", source: "global", invalid: false },
      model: { value: "model", source: "global", invalid: false },
    };
    const state = {
      target: { scope: "global" },
      globalPath: "C:\\agent\\settings.json",
      projectPath: null,
      projectCwd: null,
      projectTrust: null,
      automaticTrustPolicy: null,
      modelContext: "setup",
      revisions: { global: "revision", project: null },
      global: resolved,
      project: null,
      effective: resolved,
      enabledModels: null,
      effectiveIfTrusted: null,
      scopeIfTrusted: null,
      effectiveScope: "unrestricted",
      models: [{ provider: "local", id: "model", name: "Model", available: true }],
    };
    expect(validateProviderDefaultsState(state)).toEqual(state);
  });
});
