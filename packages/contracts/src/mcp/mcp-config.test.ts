import { describe, expect, it } from "vite-plus/test";
import { validateMcpConfigRequest, validateMcpConfigState } from "./mcp-config.js";

describe("MCP configuration contracts", () => {
  const target = { scope: "project", project: { kind: "folder", cwd: "C:\\project" } };
  const save = {
    action: "save",
    target,
    revisions: { personal: "personal-revision", project: "project-revision" },
    projectTrusted: true,
    changes: [{ action: "set", server: "local", path: ["enabled"], value: false }],
  };

  it("accepts edits without a conversation and removal of a server", () => {
    expect(validateMcpConfigRequest(save)).toEqual(save);
    expect(
      validateMcpConfigRequest({
        ...save,
        changes: [{ action: "remove", server: "local", path: [] }],
      }).action,
    ).toBe("save");
    expect(validateMcpConfigRequest({ action: "load", target: { scope: "global" } }).action).toBe(
      "load",
    );
  });

  it("rejects malformed, ambiguous or incomplete edits", () => {
    for (const invalid of [
      { ...save, changes: [] },
      { ...save, changes: [{ action: "set", server: "local", path: [] }] },
      { ...save, changes: [{ action: "remove", server: "local", path: [], value: null }] },
      { ...save, changes: [{ action: "set", server: "", path: [], value: {} }] },
      { ...save, projectTrusted: "yes" },
      { ...save, target: { scope: "project" } },
      { ...save, revisions: { personal: "", project: null } },
    ]) {
      expect(() => validateMcpConfigRequest(invalid)).toThrow();
    }
  });

  it("requires complete state and preserves unknown configuration fields", () => {
    const state = {
      target,
      personalPath: "C:\\agent\\mcp.json",
      projectPath: "C:\\project\\.pi\\mcp.json",
      projectTrusted: true,
      revisions: save.revisions,
      personal: { mcpServers: { local: { command: "run", custom: { keep: true } } } },
      project: {},
    };
    expect(validateMcpConfigState(state)).toEqual(state);
    expect(() => validateMcpConfigState({ ...state, revisions: { personal: "only" } })).toThrow();
  });
});
