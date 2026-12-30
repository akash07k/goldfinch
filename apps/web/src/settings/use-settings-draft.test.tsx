// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import { toastForeground } from "../feedback/foreground-toast";
import { useSettingsDraft, type SettingsActions } from "./use-settings-draft";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps a failed Pi profile draft and saves the corrected choice", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn(),
    composer: vi.fn(),
    storage: vi.fn(),
    logging: vi.fn(),
    profile: vi
      .fn()
      .mockRejectedValueOnce(new Error("Directory not found"))
      .mockResolvedValueOnce(undefined),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Example />));
    await act(async () => draft.setProfile({ kind: "directory", path: "C:\\missing" }));
    await act(async () => draft.save(["profile"]));
    expect(draft.failure).toContain("Directory not found");
    expect(draft.dirty).toContain("profile");
    await act(async () => draft.setProfile({ kind: "managed" }));
    await act(async () => draft.save(["profile"]));
    expect(actions.profile).toHaveBeenLastCalledWith({ kind: "managed" });
    expect(draft.dirty).not.toContain("profile");
  } finally {
    await act(async () => root.unmount());
  }
});

it("saves the question context default without changing other composer preferences", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn(),
    composer: vi.fn().mockResolvedValue(undefined),
    storage: vi.fn(),
    logging: vi.fn(),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Example />));
    expect(draft.questionContextExpanded).toBe(true);
    await act(async () => draft.setQuestionContextExpanded(false));
    expect(draft.dirty).toContain("composer");
    await act(async () => draft.save(["composer"]));
    expect(actions.composer).toHaveBeenCalledWith("enter", undefined, undefined, undefined, false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("preserves failed and unattempted sections after a partial Save all", async () => {
  const actions: SettingsActions = {
    accessibility: vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Conflict")),
    composer: vi.fn(),
    storage: vi.fn(),
    logging: vi.fn(),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {
      draft.setReading({ ...draft.reading, previewWordLimit: "80" });
      draft.setFeedback({ ...draft.feedback, typingSound: false });
      draft.setComposer("ctrl-enter");
    });
    await act(async () => draft.save(draft.dirty));
    expect(draft.failure).toContain("Conflict");
    expect(draft.dirty).toEqual(["feedback", "composer"]);
    expect(draft.feedback.typingSound).toBe(false);
    expect(draft.composer).toBe("ctrl-enter");
    expect(actions.composer).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("validates all selected sections before saving and reports a native logging failure", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn().mockResolvedValue(undefined),
    composer: vi.fn().mockResolvedValue(undefined),
    storage: vi.fn().mockResolvedValue(undefined),
    logging: vi.fn().mockResolvedValue("failed"),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {
      draft.setReading({ ...draft.reading, previewWordLimit: "" });
      draft.setLogging(true);
    });
    await act(async () => draft.save(draft.dirty));
    expect(draft.readingErrors.previewWordLimit).toContain("positive whole");
    expect(toastForeground).toHaveBeenCalledWith(
      "Correct the invalid settings before saving.",
      "error",
    );
    expect(draft.reading.previewWordLimit).toBe("");
    expect(actions.logging).not.toHaveBeenCalled();
    await act(async () => draft.save(["logging"]));
    expect(actions.logging).toHaveBeenCalledWith(true, false);
    expect(draft.warning).toContain("native logging level");
    expect(draft.dirty).toEqual(["reading"]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("requires a fresh payload opt-in after debug logging is turned off", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn(),
    composer: vi.fn(),
    storage: vi.fn(),
    logging: vi.fn().mockResolvedValue("sent"),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(
      { ...defaultSettings, logging: { debug: true, fullPayload: true } },
      true,
      actions,
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Example />));
    await act(async () => draft.setLogging(false));
    expect(draft.fullPayload).toBe(false);
    await act(async () => draft.setLogging(true));
    expect(draft.fullPayload).toBe(false);
    expect(draft.dirty).toContain("logging");
    await act(async () => draft.save(["logging"]));
    expect(actions.logging).toHaveBeenCalledWith(true, false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("blocks an invalid generation pause and saves the corrected value", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn().mockResolvedValue(undefined),
    composer: vi.fn(),
    storage: vi.fn(),
    logging: vi.fn(),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Example />));
    await act(async () =>
      draft.setFeedback({ ...draft.feedback, generationSoundPauseMs: "20001" }),
    );
    await act(async () => draft.save(["feedback"]));
    expect(draft.feedbackErrors.generationSoundPauseMs).toContain("whole number");
    expect(actions.accessibility).not.toHaveBeenCalled();
    await act(async () =>
      draft.setFeedback({ ...draft.feedback, generationSoundPauseMs: "20000" }),
    );
    await act(async () => draft.save(["feedback"]));
    expect(actions.accessibility).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "feedback",
        value: expect.objectContaining({ generationSoundPauseMs: 20_000 }),
      }),
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("clears only edited validation errors and checks again on save", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn(),
    composer: vi.fn(),
    storage: vi.fn(),
    logging: vi.fn(),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Example />));
    const savedWordLimit = draft.reading.previewWordLimit;
    await act(async () => {
      draft.setReading({ ...draft.reading, previewWordLimit: "", transcriptLoadSize: "" });
      draft.setFeedback({ ...draft.feedback, periodicIntervalSeconds: "" });
    });

    await act(async () => draft.save(draft.dirty));
    expect(draft.readingErrors.previewWordLimit).toBeTruthy();
    expect(draft.readingErrors.transcriptLoadSize).toBeTruthy();
    expect(draft.feedbackErrors.periodicIntervalSeconds).toBeTruthy();
    await act(async () => draft.setReading({ ...draft.reading, previewWordLimit: savedWordLimit }));
    expect(draft.readingErrors.previewWordLimit).toBeUndefined();
    expect(draft.readingErrors.transcriptLoadSize).toBeTruthy();
    expect(draft.feedbackErrors.periodicIntervalSeconds).toBeTruthy();
    await act(async () => draft.setFeedback({ ...draft.feedback, periodicIntervalSeconds: "0" }));
    expect(draft.feedbackErrors.periodicIntervalSeconds).toBeUndefined();
    await act(async () => draft.save(draft.dirty));
    expect(draft.feedbackErrors.periodicIntervalSeconds).toBeTruthy();
    expect(actions.accessibility).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("preserves validation errors in sections not selected for saving", async () => {
  const actions: SettingsActions = {
    accessibility: vi.fn().mockResolvedValue(undefined),
    composer: vi.fn(),
    storage: vi.fn(),
    logging: vi.fn(),
  };
  let draft!: ReturnType<typeof useSettingsDraft>;
  function Example() {
    draft = useSettingsDraft(defaultSettings, true, actions);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {
      draft.setReading({ ...draft.reading, previewWordLimit: "80" });
      draft.setFeedback({ ...draft.feedback, periodicIntervalSeconds: "0" });
    });
    await act(async () => draft.save(draft.dirty));
    expect(draft.feedbackErrors.periodicIntervalSeconds).toBeTruthy();
    await act(async () => draft.save(["reading"]));
    expect(draft.feedbackErrors.periodicIntervalSeconds).toBeTruthy();
    await act(async () => {
      draft.setFeedback({ ...draft.feedback, periodicIntervalSeconds: "1" });
      draft.setReading({ ...draft.reading, previewWordLimit: "" });
    });
    await act(async () => draft.save(draft.dirty));
    expect(draft.readingErrors.previewWordLimit).toBeTruthy();
    await act(async () => draft.save(["feedback"]));
    expect(draft.readingErrors.previewWordLimit).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
  }
});
