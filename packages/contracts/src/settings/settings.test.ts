import { Value } from "typebox/value";
import { describe, expect, it } from "vite-plus/test";
import {
  defaultSettings,
  defaultLocalNetworkSettings,
  resolveFeedbackSettings,
  resolveReadingSettings,
  samePiProfile,
  settingsSchema,
} from "./settings.js";

describe("settings contract", () => {
  it("accepts the first-use defaults and the debug preference", () => {
    expect(Value.Check(settingsSchema, defaultSettings)).toBe(true);
    expect(Value.Check(settingsSchema, { schemaVersion: 1, logging: { debug: true } })).toBe(true);
    expect(
      Value.Check(settingsSchema, {
        schemaVersion: 1,
        logging: { debug: false },
        composer: { sendKey: "ctrl-enter" },
      }),
    ).toBe(true);
    expect(
      Value.Check(settingsSchema, {
        ...defaultSettings,
        composer: { sendKey: "enter", busySend: "followUp" },
      }),
    ).toBe(true);
    expect(
      Value.Check(settingsSchema, {
        schemaVersion: 1,
        logging: { debug: false },
        sessionRoots: ["C:\\sessions"],
      }),
    ).toBe(true);
    expect(
      Value.Check(settingsSchema, {
        schemaVersion: 1,
        logging: { debug: false },
        navigation: {
          pinnedDirectories: ["C:\\project"],
          pinnedSessions: [{ cwd: "C:\\project", sessionFile: "C:\\sessions\\one.jsonl" }],
        },
      }),
    ).toBe(true);
  });

  it("uses accessibility defaults for absent preferences without overwriting saved values", () => {
    expect(resolveReadingSettings()).toEqual({
      previewMode: "words",
      previewTime: "relative",
      previewClockWithRelative: false,
      previewClockExcludeRecent: false,
      previewClockRecentHours: 1,
      previewWordLimit: 50,
      announceWordCount: true,
      transcriptLoadSize: 50,
      respectPiReasoningVisibility: false,
      headingLevels: "nested",
      doublePressIntervalMs: 500,
    });
    const saved = { periodicStatus: false, events: { queue: { speech: false } } };
    const feedback = resolveFeedbackSettings(saved);
    expect(feedback.periodicStatus).toBe(false);
    expect(feedback.periodicIntervalSeconds).toBe(5);
    expect(feedback.typingSound).toBe(true);
    expect(feedback.inputCountdown).toBe(true);
    expect(feedback.inputWarningSeconds).toEqual([60, 10]);
    expect(feedback.generationSoundPauseMs).toBeUndefined();
    const savedPause = { typingSound: false, generationSoundPauseMs: 20_000 };
    expect(resolveFeedbackSettings(savedPause)).toMatchObject(savedPause);
    expect(Value.Check(settingsSchema, { ...defaultSettings, feedback: savedPause })).toBe(true);
    expect(feedback.soundTheme).toBe("finch");
    expect(resolveFeedbackSettings({ soundTheme: "" }).soundTheme).toBe("");
    expect(resolveFeedbackSettings({ soundTheme: "Ocean" }).soundTheme).toBe("Ocean");
    expect(feedback.events.queue).toEqual({ speech: false, sound: true });
    expect(feedback.events.tools).toEqual({ speech: false, sound: true });
    expect(saved).toEqual({ periodicStatus: false, events: { queue: { speech: false } } });
    expect(
      Value.Check(settingsSchema, {
        ...defaultSettings,
        reading: { previewMode: "full", previewTime: "clock" },
        feedback: saved,
      }),
    ).toBe(true);
    expect(resolveReadingSettings({ previewTime: "clock" }).previewTime).toBe("clock");
  });

  it("preserves independent feedback mute preferences", () => {
    expect(resolveFeedbackSettings()).toMatchObject({
      soundMuted: false,
      progressSpeechMuted: false,
    });
    const feedback = { soundMuted: true, progressSpeechMuted: false };
    expect(Value.Check(settingsSchema, { ...defaultSettings, feedback })).toBe(true);
    expect(resolveFeedbackSettings(feedback)).toMatchObject(feedback);
  });

  it("accepts a valid Local network preference", () => {
    expect(
      Value.Check(settingsSchema, {
        ...defaultSettings,
        localNetwork: defaultLocalNetworkSettings,
      }),
    ).toBe(true);
    expect(
      Value.Check(settingsSchema, {
        ...defaultSettings,
        localNetwork: { enabled: true, port: 65535 },
      }),
    ).toBe(true);
  });

  it("accepts explicit Pi profiles without changing the settings version", () => {
    for (const piProfile of [
      { kind: "shared" },
      { kind: "managed" },
      { kind: "directory", path: "C:\\profile" },
    ]) {
      expect(Value.Check(settingsSchema, { ...defaultSettings, piProfile })).toBe(true);
    }
  });

  it("compares Pi profiles by their choice and path, not property order", () => {
    expect(
      samePiProfile(
        { kind: "directory", path: "C:\\profile" },
        { path: "C:\\profile", kind: "directory" },
      ),
    ).toBe(true);
    expect(
      samePiProfile(
        { kind: "directory", path: "C:\\profile" },
        { kind: "directory", path: "C:\\other" },
      ),
    ).toBe(false);
    expect(samePiProfile({ kind: "shared" }, { kind: "managed" })).toBe(false);
  });

  it.each([
    { schemaVersion: 2, logging: { debug: false } },
    { schemaVersion: 1, logging: { debug: "false" } },
    { schemaVersion: 1, logging: {} },
    { schemaVersion: 1, logging: { debug: false, other: true } },
    { schemaVersion: 1, logging: { debug: false }, other: true },
    { schemaVersion: 1, logging: { debug: false }, composer: { sendKey: "shift-enter" } },
    { ...defaultSettings, composer: { sendKey: "enter", busySend: "invalid" } },
    { schemaVersion: 1, logging: { debug: false }, composer: { sendKey: "enter", extra: true } },
    { schemaVersion: 1, logging: { debug: false }, sessionRoots: [""] },
    { ...defaultSettings, piProfile: { kind: "directory", path: "" } },
    { ...defaultSettings, piProfile: { kind: "shared", path: "unexpected" } },
    { ...defaultSettings, piProfile: { kind: "unknown" } },
    { ...defaultSettings, reading: { transcriptLoadSize: 0 } },
    { ...defaultSettings, reading: { previewWordLimit: 1.5 } },
    { ...defaultSettings, reading: { previewTime: "unknown" } },
    { ...defaultSettings, reading: { previewClockRecentHours: 0 } },
    { ...defaultSettings, reading: { doublePressIntervalMs: 0 } },
    { ...defaultSettings, reading: { unexpected: true } },
    { ...defaultSettings, feedback: { periodicIntervalSeconds: -1 } },
    { ...defaultSettings, localNetwork: { enabled: true, port: 0 } },
    { ...defaultSettings, localNetwork: { enabled: true, port: 65536 } },
    { ...defaultSettings, localNetwork: { enabled: true, port: 1.5 } },
    { ...defaultSettings, localNetwork: { enabled: true, port: 4771, extra: true } },
    { ...defaultSettings, feedback: { generationSoundPauseMs: -1 } },
    { ...defaultSettings, feedback: { generationSoundPauseMs: 1.5 } },
    { ...defaultSettings, feedback: { generationSoundPauseMs: 20_001 } },
    { ...defaultSettings, feedback: { inputWarningSeconds: [10, 10] } },
    { ...defaultSettings, feedback: { inputWarningSeconds: [0] } },
    { ...defaultSettings, feedback: { events: { queue: { unexpected: true } } } },
    { ...defaultSettings, feedback: { events: { unknown: { sound: true } } } },
    { schemaVersion: 1, logging: { debug: false }, navigation: { pinnedDirectories: [] } },
    {
      schemaVersion: 1,
      logging: { debug: false },
      navigation: { pinnedDirectories: [], pinnedSessions: [{ cwd: "", sessionFile: "a" }] },
    },
    {
      schemaVersion: 1,
      logging: { debug: false },
      navigation: { pinnedDirectories: [], pinnedSessions: [], unexpected: true },
    },
  ])("rejects unsupported settings %#", (settings) => {
    expect(Value.Check(settingsSchema, settings)).toBe(false);
  });
});
