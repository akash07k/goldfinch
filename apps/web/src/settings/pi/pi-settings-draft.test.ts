import { expect, it } from "vite-plus/test";
import { formatPiSetting, parsePiSetting } from "./pi-settings-draft";

it("parses numeric and timeout controls without losing explicit zero or disabled", () => {
  expect(parsePiSetting("compaction.reserveTokens", "0")).toBe(0);
  expect(parsePiSetting("compaction.reserveTokens", "-1")).toBeUndefined();
  expect(parsePiSetting("compaction.reserveTokens", "1.5")).toBeUndefined();
  expect(parsePiSetting("retry.baseDelayMs", "1.5")).toBe(1.5);
  expect(parsePiSetting("httpIdleTimeoutMs", "1.5")).toBe(1.5);
  expect(parsePiSetting("codemode.inlineBudget", "-1")).toBeUndefined();
  expect(parsePiSetting("httpIdleTimeoutMs", "disabled")).toBe("disabled");
  expect(parsePiSetting("httpIdleTimeoutMs", "")).toBeUndefined();
});

it("preserves explicit empty lists and formats resource paths", () => {
  expect(parsePiSetting("extensions", "")).toEqual([]);
  expect(parsePiSetting("extensions", "one\n-two")).toEqual(["one", "-two"]);
  expect(formatPiSetting(["one", "-two"])).toBe("one\n-two");
  expect(parsePiSetting("steeringMode", "unsupported")).toBeUndefined();
});
