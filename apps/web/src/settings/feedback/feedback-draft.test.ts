import { describe, expect, it } from "vite-plus/test";
import { feedbackDraft, parseFeedbackDraft } from "./feedback-draft";

describe("feedback settings draft", () => {
  it("resolves partial event settings without losing defaults", () => {
    const draft = feedbackDraft({ events: { thinking: { sound: false } } });
    expect(draft.events.thinking).toEqual({ sound: false, speech: true });
    expect(draft.events.queue).toEqual({ sound: false, speech: false });
    expect(parseFeedbackDraft(draft).value?.periodicIntervalSeconds).toBe(5);
  });

  it("preserves independently selected tool and interruption feedback", () => {
    const events = {
      tools: { speech: true, sound: false },
      toolInterrupted: { speech: false, sound: true },
    };
    const draft = feedbackDraft({ events });
    expect(parseFeedbackDraft(draft).value?.events).toMatchObject(events);
  });

  it("rejects an empty or non-positive interval while retaining the draft", () => {
    const draft = { ...feedbackDraft(), periodicIntervalSeconds: "" };
    expect(parseFeedbackDraft(draft)).toEqual({
      value: undefined,
      errors: { periodicIntervalSeconds: "Enter a positive number of seconds." },
    });
    expect(draft.periodicIntervalSeconds).toBe("");
  });

  it.each(["-1", "1.5", "20001"])("rejects invalid pause %j", (pause) => {
    const result = parseFeedbackDraft({ ...feedbackDraft(), generationSoundPauseMs: pause });
    expect(result.value).toBeUndefined();
    expect(result.errors.generationSoundPauseMs).toContain("whole number");
  });

  it("preserves automatic cadence when the pause field is blank", () => {
    const draft = feedbackDraft();
    expect(draft.generationSoundPauseMs).toBe("");
    expect(parseFeedbackDraft(draft).value?.generationSoundPauseMs).toBeUndefined();
  });

  it.each([0, 20_000])("accepts and preserves pause %i", (pause) => {
    const draft = feedbackDraft({ typingSound: false, generationSoundPauseMs: pause });
    expect(parseFeedbackDraft(draft).value).toMatchObject({
      typingSound: false,
      generationSoundPauseMs: pause,
    });
  });

  it("supports configurable countdown visibility and multiple warnings", () => {
    const defaults = feedbackDraft();
    expect(defaults.inputCountdown).toBe(true);
    expect(defaults.inputWarningSeconds).toBe("60, 10");
    const saved = parseFeedbackDraft({
      ...defaults,
      inputCountdown: false,
      inputWarningSeconds: "90, 15, 5",
    });
    expect(saved.value).toMatchObject({
      inputCountdown: false,
      inputWarningSeconds: [90, 15, 5],
    });
    expect(
      parseFeedbackDraft({ ...defaults, inputWarningSeconds: "" }).value?.inputWarningSeconds,
    ).toEqual([]);
  });

  it.each(["0", "-1", "1.5", "10,,5", "1, 1", "abc"])(
    "rejects invalid input warning thresholds %j",
    (thresholds) => {
      const result = parseFeedbackDraft({ ...feedbackDraft(), inputWarningSeconds: thresholds });
      expect(result.value).toBeUndefined();
      expect(result.errors.inputWarningSeconds).toBeTruthy();
    },
  );
});
