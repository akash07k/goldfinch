import {
  maxGenerationSoundPauseMs,
  resolveFeedbackSettings,
  type FeedbackSettings,
} from "contracts";

type ResolvedFeedback = ReturnType<typeof resolveFeedbackSettings>;
export type FeedbackDraft = Omit<
  ResolvedFeedback,
  "periodicIntervalSeconds" | "generationSoundPauseMs" | "inputWarningSeconds"
> & {
  periodicIntervalSeconds: string;
  generationSoundPauseMs: string;
  inputWarningSeconds: string;
};
export type FeedbackErrors = Partial<
  Record<"periodicIntervalSeconds" | "generationSoundPauseMs" | "inputWarningSeconds", string>
>;

export function feedbackDraft(settings?: FeedbackSettings): FeedbackDraft {
  const resolved = resolveFeedbackSettings(settings);
  return {
    ...resolved,
    periodicIntervalSeconds: String(resolved.periodicIntervalSeconds),
    generationSoundPauseMs:
      resolved.generationSoundPauseMs === undefined ? "" : String(resolved.generationSoundPauseMs),
    inputWarningSeconds: resolved.inputWarningSeconds.join(", "),
  };
}

export function parseFeedbackDraft(
  draft: FeedbackDraft,
):
  | { value: ResolvedFeedback; errors: FeedbackErrors }
  | { value: undefined; errors: FeedbackErrors } {
  const periodicIntervalSeconds = Number(draft.periodicIntervalSeconds);
  const generationSoundPauseMs = draft.generationSoundPauseMs.trim()
    ? Number(draft.generationSoundPauseMs)
    : undefined;
  const warningParts = draft.inputWarningSeconds.trim()
    ? draft.inputWarningSeconds.split(",").map((part) => part.trim())
    : [];
  const inputWarningSeconds = warningParts.map(Number);
  const errors: FeedbackErrors = {};
  if (!Number.isFinite(periodicIntervalSeconds) || periodicIntervalSeconds <= 0)
    errors.periodicIntervalSeconds = "Enter a positive number of seconds.";
  if (
    generationSoundPauseMs !== undefined &&
    (!Number.isInteger(generationSoundPauseMs) ||
      generationSoundPauseMs < 0 ||
      generationSoundPauseMs > maxGenerationSoundPauseMs)
  )
    errors.generationSoundPauseMs = `Enter a whole number from 0 to ${maxGenerationSoundPauseMs} milliseconds.`;
  if (
    warningParts.some((part) => !/^\d+$/.test(part)) ||
    inputWarningSeconds.some((value) => !Number.isSafeInteger(value) || value <= 0) ||
    new Set(inputWarningSeconds).size !== inputWarningSeconds.length
  )
    errors.inputWarningSeconds = "Enter distinct positive whole seconds separated by commas.";
  if (Object.keys(errors).length) return { value: undefined, errors };
  return {
    value: { ...draft, periodicIntervalSeconds, generationSoundPauseMs, inputWarningSeconds },
    errors,
  };
}
