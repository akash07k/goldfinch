import { describe, expect, it } from "vite-plus/test";
import { validateComposerSendKeyAction, validateFoundationStateEvent } from "./foundation.js";
import { defaultSettings } from "./settings/settings.js";

describe("foundation state event", () => {
  it("accepts a version and valid settings", () => {
    const state = { type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings };
    expect(validateFoundationStateEvent(state)).toEqual(state);
  });

  it("validates the reported backend path style", () => {
    const state = { type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings };
    expect(validateFoundationStateEvent({ ...state, pathStyle: "posix" }).pathStyle).toBe("posix");
    expect(validateFoundationStateEvent({ ...state, pathStyle: "windows" }).pathStyle).toBe(
      "windows",
    );
    expect(() => validateFoundationStateEvent({ ...state, pathStyle: "unknown" })).toThrow();
  });

  it("accepts only supported composer send-key actions", () => {
    expect(validateComposerSendKeyAction({ sendKey: "enter" })).toEqual({ sendKey: "enter" });
    expect(validateComposerSendKeyAction({ sendKey: "ctrl-enter" })).toEqual({
      sendKey: "ctrl-enter",
    });
    expect(validateComposerSendKeyAction({ sendKey: "enter", busySend: "followUp" })).toEqual({
      sendKey: "enter",
      busySend: "followUp",
    });
    expect(() => validateComposerSendKeyAction({ sendKey: "shift-enter" })).toThrow();
    expect(() =>
      validateComposerSendKeyAction({ sendKey: "enter", busySend: "invalid" }),
    ).toThrow();
    expect(() => validateComposerSendKeyAction({ sendKey: "enter", extra: true })).toThrow();
  });

  it.each([
    { type: "foundation-state", appVersion: "", settings: defaultSettings },
    { type: "unknown", appVersion: "0.1.0", settings: defaultSettings },
    {
      type: "foundation-state",
      appVersion: "0.1.0",
      settings: { ...defaultSettings, extra: true },
    },
    { type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings, extra: true },
  ])("rejects malformed or unsupported state %#", (state) => {
    expect(() => validateFoundationStateEvent(state)).toThrow();
  });
});
