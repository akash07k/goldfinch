import { resolveReadingSettings, type ReadingSettings } from "contracts";

type ResolvedReading = ReturnType<typeof resolveReadingSettings>;
export type ReadingDraft = Omit<
  ResolvedReading,
  "previewWordLimit" | "transcriptLoadSize" | "doublePressIntervalMs" | "previewClockRecentHours"
> & {
  previewWordLimit: string;
  transcriptLoadSize: string;
  doublePressIntervalMs: string;
  previewClockRecentHours: string;
};
export type ReadingErrors = Partial<
  Record<
    "previewWordLimit" | "transcriptLoadSize" | "doublePressIntervalMs" | "previewClockRecentHours",
    string
  >
>;

export function readingDraft(settings?: ReadingSettings): ReadingDraft {
  const resolved = resolveReadingSettings(settings);
  return {
    ...resolved,
    previewWordLimit: String(resolved.previewWordLimit),
    transcriptLoadSize: String(resolved.transcriptLoadSize),
    doublePressIntervalMs: String(resolved.doublePressIntervalMs),
    previewClockRecentHours: String(resolved.previewClockRecentHours),
  };
}

export function parseReadingDraft(
  draft: ReadingDraft,
): { value: ResolvedReading; errors: ReadingErrors } | { value: undefined; errors: ReadingErrors } {
  const previewWordLimit = Number(draft.previewWordLimit);
  const transcriptLoadSize = Number(draft.transcriptLoadSize);
  const doublePressIntervalMs = Number(draft.doublePressIntervalMs);
  const previewClockRecentHours = Number(draft.previewClockRecentHours);
  const errors: ReadingErrors = {};
  if (!Number.isSafeInteger(previewWordLimit) || previewWordLimit < 1)
    errors.previewWordLimit = "Enter a positive whole number of words.";
  if (!Number.isSafeInteger(transcriptLoadSize) || transcriptLoadSize < 1)
    errors.transcriptLoadSize = "Enter a positive whole number of messages.";
  if (!Number.isFinite(doublePressIntervalMs) || doublePressIntervalMs <= 0)
    errors.doublePressIntervalMs = "Enter a positive number of milliseconds.";
  if (!Number.isFinite(previewClockRecentHours) || previewClockRecentHours <= 0)
    errors.previewClockRecentHours = "Enter a positive number of hours.";
  if (Object.keys(errors).length) return { value: undefined, errors };
  return {
    value: {
      ...draft,
      previewWordLimit,
      transcriptLoadSize,
      doublePressIntervalMs,
      previewClockRecentHours,
    },
    errors,
  };
}
