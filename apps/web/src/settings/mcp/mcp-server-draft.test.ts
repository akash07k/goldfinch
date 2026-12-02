import { expect, it } from "vite-plus/test";
import {
  newMcpServerDraft,
  parseMcpServerDraft,
  setMcpServerField,
  setMcpToolExposure,
} from "./mcp-server-draft";

it("updates server settings without removing unrelated configuration", () => {
  const original = JSON.stringify({
    command: "program",
    args: ["--stdio"],
    custom: { keep: true },
    toolExposure: { original: "hidden" },
  });
  const enabled = setMcpServerField(original, "enabled", false);
  const exposure = setMcpServerField(enabled, "exposure", "direct");
  const tool = setMcpToolExposure(exposure, "another tool", "deferred");
  expect(parseMcpServerDraft(tool)).toEqual({
    command: "program",
    args: ["--stdio"],
    custom: { keep: true },
    enabled: false,
    exposure: "direct",
    toolExposure: { original: "hidden", "another tool": "deferred" },
  });
  expect(parseMcpServerDraft(setMcpToolExposure(tool, "original", undefined))).toMatchObject({
    toolExposure: { "another tool": "deferred" },
  });
});

it("creates transport and override templates and rejects invalid drafts", () => {
  expect(parseMcpServerDraft(newMcpServerDraft("stdio"))).toEqual({
    command: "",
    args: [],
    env: {},
  });
  expect(parseMcpServerDraft(newMcpServerDraft("http"))).toEqual({ url: "", headers: {} });
  expect(parseMcpServerDraft(newMcpServerDraft("override"))).toEqual({});
  expect(() => parseMcpServerDraft("invalid")).toThrow("valid JSON");
  expect(() => parseMcpServerDraft("[]")).toThrow("JSON object");
  expect(() => setMcpToolExposure('{"toolExposure": false}', "tool", "direct")).toThrow(
    "Tool exposure",
  );
  expect(() => setMcpToolExposure("{}", "", "direct")).toThrow("original tool name");
});

it("treats special tool names as ordinary configuration keys", () => {
  const edited = setMcpToolExposure("{}", "__proto__", "hidden");
  expect(parseMcpServerDraft(edited)).toEqual({ toolExposure: { ["__proto__"]: "hidden" } });
});
