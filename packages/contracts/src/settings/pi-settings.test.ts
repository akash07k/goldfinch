import { describe, expect, it } from "vite-plus/test";
import {
  validatePiSettingsRequest,
  validatePiSettingsSaveResult,
  validatePiSettingsState,
} from "./pi-settings.js";

const request = {
  action: "save",
  target: { scope: "global" },
  revisions: { global: "revision", project: null },
  projectTrust: null,
};

describe("Pi settings requests", () => {
  it("accepts supported values and explicit clearing", () => {
    for (const change of [
      { field: "compaction.enabled", value: false },
      { field: "compaction.model.reserveTokens", model: "local/model", value: 0 },
      { field: "modelThinkingLevels", model: "local/model", value: "high" },
      { field: "httpIdleTimeoutMs", value: "disabled" },
      { field: "retry.baseDelayMs", value: 1.5 },
      { field: "thinkingBudgets.low", value: -1 },
      { field: "httpIdleTimeoutMs", value: 1.5 },
      { field: "defaultTools", value: ["-bash", "+powershell"] },
      { field: "retry.provider.maxRetries", value: null },
    ]) {
      expect(validatePiSettingsRequest({ ...request, ...change })).toMatchObject(change);
    }
  });

  it("rejects unknown fields, wrong values, and invalid model keys", () => {
    for (const change of [
      { field: "packages", value: ["npm:example"] },
      { field: "compaction.enabled", value: "false" },
      { field: "compaction.reserveTokens", value: -1 },
      { field: "compaction.reserveTokens", value: 0.5 },
      { field: "codemode.inlineBudget", value: -1 },
      { field: "retry.maxRetries", value: 1.5 },
      { field: "retry.provider.maxRetryDelayMs", value: -1 },
      { field: "branchSummary.reserveTokens", value: -1 },
      { field: "httpIdleTimeoutMs", value: -1 },
      { field: "transport", value: "other" },
      { field: "modelThinkingLevels", model: "missing-provider", value: "high" },
      { field: "images.blockImages", model: "local/model", value: true },
    ]) {
      expect(() => validatePiSettingsRequest({ ...request, ...change })).toThrow();
    }
  });

  it("rejects project cache warming and extra request properties", () => {
    expect(() =>
      validatePiSettingsRequest({
        ...request,
        target: { scope: "project", project: { kind: "folder", cwd: "C:\\project" } },
        field: "cacheWarming",
        value: "idle",
      }),
    ).toThrow();
    expect(() =>
      validatePiSettingsRequest({
        ...request,
        field: "images.autoResize",
        value: true,
        extra: "unexpected",
      }),
    ).toThrow();
  });

  it("validates field-specific loads and settings results", () => {
    const target = { scope: "global" };
    expect(
      validatePiSettingsRequest({
        action: "load",
        target,
        field: "modelThinkingLevels",
        model: "local/model",
      }),
    ).toMatchObject({ field: "modelThinkingLevels", model: "local/model" });
    expect(() =>
      validatePiSettingsRequest({ action: "load", target, field: "modelThinkingLevels" }),
    ).toThrow();
    const slot = { present: false, invalid: false, value: null };
    expect(
      validatePiSettingsState({
        target,
        field: "compaction.enabled",
        globalPath: "C:\\settings.json",
        projectPath: null,
        projectCwd: null,
        projectTrust: null,
        revisions: { global: "revision", project: null },
        global: slot,
        project: null,
        effective: { source: "built-in", value: true },
      }).effective,
    ).toEqual({ source: "built-in", value: true });
    expect(() =>
      validatePiSettingsSaveResult({ status: "saved", application: "unknown" }),
    ).toThrow();
  });
});
