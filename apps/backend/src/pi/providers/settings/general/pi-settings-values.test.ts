import { expect, it } from "bun:test";
import { resolvePiSetting } from "./pi-settings-values";

function snapshot(settings: Record<string, unknown>) {
  return { settings, contents: JSON.stringify(settings) };
}

it("reports Pi's codemode defaults and respects configured values", () => {
  const empty = snapshot({});
  expect(
    resolvePiSetting("codemode.inlineBudget", undefined, empty, undefined, true).effective,
  ).toMatchObject({ source: "built-in", value: 0 });
  const configured = snapshot({ codemode: { inlineBudget: 3000 } });
  expect(
    resolvePiSetting("codemode.inlineBudget", undefined, configured, undefined, true).effective,
  ).toMatchObject({ source: "global", value: 3000 });
});

it("resolves per-model compaction independently of the ordinary project limit", () => {
  const global = snapshot({
    compaction: { reserveTokens: 100, modelOverrides: { "local/a": { reserveTokens: 30 } } },
  });
  const project = snapshot({ compaction: { reserveTokens: 200 } });
  expect(
    resolvePiSetting("compaction.model.reserveTokens", "local/a", global, project, true),
  ).toMatchObject({
    global: { present: true, value: 30 },
    project: { present: false },
    effective: { source: "global", value: 30 },
  });
  expect(
    resolvePiSetting("compaction.model.keepRecentTokens", "local/a", global, project, true),
  ).toMatchObject({ effective: { source: "built-in", value: 20000 } });
});

it("uses Pi's tool modifiers and identifies resource combination without installing packages", () => {
  const global = snapshot({ defaultTools: ["read", "bash"], extensions: ["global.ts"] });
  const project = snapshot({ defaultTools: ["-bash", "+edit"], extensions: ["-global.ts"] });
  expect(
    resolvePiSetting("defaultTools", undefined, global, project, true).effective,
  ).toMatchObject({
    source: "combined",
    value: ["read", "edit"],
  });
  expect(resolvePiSetting("extensions", undefined, global, project, true).effective).toMatchObject({
    source: "combined",
    value: null,
  });
  expect(
    resolvePiSetting("defaultTools", undefined, global, snapshot({ defaultTools: [] }), true)
      .effective,
  ).toMatchObject({ source: "combined", value: ["read", "bash"] });
});

it("honors trust, global-only warming, and legacy Pi settings", () => {
  const global = snapshot({ queueMode: "all", cacheWarming: "streaming" });
  const project = snapshot({ steeringMode: "one-at-a-time", cacheWarming: "off" });
  expect(
    resolvePiSetting("steeringMode", undefined, global, project, false).effective,
  ).toMatchObject({
    source: "global",
    value: "all",
    explanation: expect.stringContaining(
      "clearing removes that legacy value in the selected target",
    ),
  });
  expect(resolvePiSetting("steeringMode", undefined, global, project, null).effective).toBeNull();
  expect(
    resolvePiSetting("cacheWarming", undefined, global, project, true).effective,
  ).toMatchObject({ source: "global", value: "streaming" });
});

it.each([
  { field: "steeringMode" as const, settings: { queueMode: "all" }, value: "all" },
  { field: "transport" as const, settings: { websockets: true }, value: "websocket" },
  {
    field: "retry.provider.maxRetryDelayMs" as const,
    settings: { retry: { maxDelayMs: 2500 } },
    value: 2500,
  },
])("exposes legacy $field as a clearable value in either target", ({ field, settings, value }) => {
  const empty = snapshot({});
  const legacy = snapshot(settings);
  expect(resolvePiSetting(field, undefined, legacy, undefined, true).global).toEqual({
    present: true,
    invalid: false,
    value,
  });
  for (const trusted of [true, false, null]) {
    expect(resolvePiSetting(field, undefined, empty, legacy, trusted).project).toEqual({
      present: true,
      invalid: false,
      value,
    });
  }
});

it("keeps the modern value when a legacy alternative also exists", () => {
  const global = snapshot({ steeringMode: "one-at-a-time", queueMode: "all" });
  expect(resolvePiSetting("steeringMode", undefined, global, undefined, true).global).toEqual({
    present: true,
    invalid: false,
    value: "one-at-a-time",
  });
});

it("keeps an invalid legacy value visible and clearable", () => {
  const global = snapshot({ websockets: "invalid" });
  expect(resolvePiSetting("transport", undefined, global, undefined, true).global).toEqual({
    present: true,
    invalid: true,
    value: null,
  });
});

it("does not mistake valid Pi decimal settings for malformed data", () => {
  const global = snapshot({ retry: { baseDelayMs: 1.5 } });
  expect(resolvePiSetting("retry.baseDelayMs", undefined, global, undefined, true)).toMatchObject({
    global: { present: true, invalid: false, value: 1.5 },
    effective: { source: "global", value: 1.5 },
  });
});

it("reports inherited provider timeouts and default thinking without claiming a session change", () => {
  const global = snapshot({ httpIdleTimeoutMs: "disabled" });
  expect(
    resolvePiSetting("retry.provider.timeoutMs", undefined, global, undefined, true).effective,
  ).toMatchObject({ source: "global", value: 2147483647 });
  expect(
    resolvePiSetting("modelThinkingLevels", "local/a", global, undefined, true).effective,
  ).toMatchObject({ source: "built-in", value: "medium" });
});

it("does not hide nested duplicate keys while loading", () => {
  const contents = '{"compaction":{"enabled":true,"enabled":false}}';
  expect(() =>
    resolvePiSetting(
      "compaction.enabled",
      undefined,
      { contents, settings: JSON.parse(contents) },
      undefined,
      true,
    ),
  ).toThrow(/duplicate keys/);
});

it("shows legacy skill paths and skill-command choices without losing their other properties", () => {
  const global = snapshot({
    skills: { customDirectories: ["old"], enableSkillCommands: false, other: "keep" },
  });
  expect(resolvePiSetting("skills", undefined, global, undefined, true).global).toEqual({
    present: true,
    invalid: false,
    value: ["old"],
  });
  expect(
    resolvePiSetting("enableSkillCommands", undefined, global, undefined, true).global,
  ).toEqual({
    present: true,
    invalid: false,
    value: false,
  });
});
