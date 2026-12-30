import { describe, expect, it } from "vite-plus/test";
import {
  createRuntimeDiagnosticsReport,
  formatRuntimeDiagnostics,
  validateComposerSendKeyAction,
  validateDesktopRuntimeInfo,
  validateFoundationStateEvent,
} from "./foundation.js";
import { defaultSettings } from "./settings/settings.js";

describe("foundation state event", () => {
  it("accepts a version and valid settings", () => {
    const state = { type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings };
    expect(validateFoundationStateEvent(state)).toEqual(state);
  });

  it("limits diagnostics to runtime identity and excludes other state", () => {
    const state = {
      type: "foundation-state" as const,
      appVersion: "0.1.0",
      settings: { ...defaultSettings, privateMarker: "not-for-report" },
      runtime: { os: "win32", arch: "x64", bunVersion: "1.5.0" },
    };
    const report = createRuntimeDiagnosticsReport(state, "connected", {
      desktop: null,
      desktopShell: false,
      remote: true,
      userAgent: "Chrome/134.0 extra-user-agent-data",
      mute: {
        soundMuted: false,
        soundSource: "persisted",
        progressSpeechMuted: true,
        progressSpeechSource: "runtime",
      },
    });
    const output = formatRuntimeDiagnostics(report);
    expect(output).toContain("Connection: connected (Remote)");
    expect(output).toContain("Progress speech: muted (runtime)");
    expect(output).toContain("Version: 134.0");
    expect(output).not.toContain("not-for-report");
    expect(output).not.toContain("extra-user-agent-data");
    expect(
      createRuntimeDiagnosticsReport(
        { ...state, appVersion: "invalid private text" },
        "connected",
        {
          desktop: null,
          desktopShell: false,
          remote: true,
          userAgent: "",
          mute: report.mute,
        },
      ).backend.appVersion,
    ).toBeNull();
  });

  it("rejects malformed or extra desktop identity fields", () => {
    const desktop = {
      appVersion: "0.1.0",
      build: "debug",
      gitRevision: null,
      os: "windows",
      arch: "x86_64",
      bunVersion: "1.5.0",
      piVersion: "1.12.0",
      packageInfoError: false,
      localLogsAvailable: true,
    };
    expect(validateDesktopRuntimeInfo(desktop)).toEqual(desktop);
    expect(() => validateDesktopRuntimeInfo({ ...desktop, extra: "unexpected" })).toThrow();
    expect(() => validateDesktopRuntimeInfo({ ...desktop, piVersion: "not a version" })).toThrow();
  });

  it("validates the reported backend path style", () => {
    const state = { type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings };
    expect(validateFoundationStateEvent({ ...state, pathStyle: "posix" }).pathStyle).toBe("posix");
    expect(validateFoundationStateEvent({ ...state, pathStyle: "windows" }).pathStyle).toBe(
      "windows",
    );
    expect(() => validateFoundationStateEvent({ ...state, pathStyle: "unknown" })).toThrow();
  });

  it("validates optional backend runtime identity", () => {
    const state = { type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings };
    const runtime = { os: "windows", arch: "x64", bunVersion: "1.5.0" };
    expect(validateFoundationStateEvent({ ...state, runtime }).runtime).toEqual(runtime);
    expect(() =>
      validateFoundationStateEvent({ ...state, runtime: { ...runtime, os: "" } }),
    ).toThrow();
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
