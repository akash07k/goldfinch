import { describe, expect, it } from "vite-plus/test";
import { parseReadingDraft, readingDraft } from "./reading-draft";

describe("reading settings draft", () => {
  it("uses defaults and preserves a saved full-message preference", () => {
    const draft = readingDraft({ previewMode: "full", transcriptLoadSize: 75 });
    expect(draft.previewMode).toBe("full");
    expect(draft.previewWordLimit).toBe("50");
    expect(draft.transcriptLoadSize).toBe("75");
    expect(parseReadingDraft(draft).value?.doublePressIntervalMs).toBe(500);
  });

  it("reports invalid counts and intervals without losing the entered values", () => {
    const draft = {
      ...readingDraft(),
      previewWordLimit: "",
      transcriptLoadSize: "1.5",
      doublePressIntervalMs: "0",
      previewClockRecentHours: "",
    };
    const parsed = parseReadingDraft(draft);
    expect(parsed.value).toBeUndefined();
    expect(parsed.errors).toEqual({
      previewWordLimit: "Enter a positive whole number of words.",
      transcriptLoadSize: "Enter a positive whole number of messages.",
      doublePressIntervalMs: "Enter a positive number of milliseconds.",
      previewClockRecentHours: "Enter a positive number of hours.",
    });
    expect(draft.previewWordLimit).toBe("");
  });
});
