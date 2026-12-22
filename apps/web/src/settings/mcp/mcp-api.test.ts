import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadMcpConfig, runMcpAction, saveMcpConfig } from "./mcp-api";

afterEach(() => vi.unstubAllGlobals());

it("loads and saves MCP configuration through validated requests", async () => {
  const target = { scope: "global" as const };
  const state = {
    target,
    personalPath: "C:\\agent\\mcp.json",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: {},
    project: null,
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadMcpConfig(target)).toEqual(state);
  await saveMcpConfig({
    action: "save",
    target,
    revisions: state.revisions,
    projectTrusted: null,
    changes: [{ action: "set", server: "fixture", path: [], value: { command: "run" } }],
  });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/settings/mcp-config",
    "/api/settings/mcp-config",
  ]);
  expect(fetch.mock.calls[0]?.[1]).toEqual({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "load", target }),
  });
  expect(fetch.mock.calls[1]?.[1]).toEqual({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      action: "save",
      target,
      revisions: state.revisions,
      projectTrusted: null,
      changes: [{ action: "set", server: "fixture", path: [], value: { command: "run" } }],
    }),
  });
});

it("rejects unconfirmed saves and action results for a different session", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ sessionId: "other", notices: [], tools: [] })),
  );
  await expect(
    saveMcpConfig({
      action: "save",
      target: { scope: "global" },
      revisions: { personal: "one", project: null },
      projectTrusted: null,
      changes: [{ action: "remove", server: "fixture", path: [] }],
    }),
  ).rejects.toThrow("Cannot confirm");
  await expect(runMcpAction({ sessionId: "expected", action: "status" })).rejects.toThrow(
    "another conversation",
  );
});
