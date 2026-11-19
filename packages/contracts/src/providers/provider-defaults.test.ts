import { describe, expect, it } from "vite-plus/test";
import {
  validateProviderDefaultsRequest,
  validateProviderDefaultsSaveResult,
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
  });
});
