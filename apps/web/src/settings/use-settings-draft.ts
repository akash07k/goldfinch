import { useRef, useState } from "react";
import { samePiProfile } from "contracts";
import type {
  AccessibilityAction,
  ComposerBusySend,
  ComposerEditLatestKey,
  ComposerSendKey,
  DebugActionResult,
  PiProfile,
  QuestionPresentation,
  Settings,
} from "contracts";
import { toastForeground } from "../feedback/foreground-toast";
import { HttpError } from "../platform/http";
import {
  feedbackDraft,
  parseFeedbackDraft,
  type FeedbackDraft,
  type FeedbackErrors,
} from "./feedback/feedback-draft";
import {
  parseReadingDraft,
  readingDraft,
  type ReadingDraft,
  type ReadingErrors,
} from "./reading/reading-draft";

export type SettingsSection =
  | "reading"
  | "feedback"
  | "composer"
  | "storage"
  | "logging"
  | "profile";
export type SettingsActions = {
  automaticCatalogRefresh?: (enabled: boolean) => Promise<void>;
  accessibility: (action: AccessibilityAction) => Promise<void>;
  composer: (
    sendKey: ComposerSendKey,
    busySend?: ComposerBusySend,
    questionPresentation?: QuestionPresentation,
    editLatestKey?: ComposerEditLatestKey,
    questionContextExpanded?: boolean,
  ) => Promise<void>;
  storage: (roots: string[]) => Promise<void>;
  logging: (debug: boolean, fullPayload: boolean) => Promise<DebugActionResult["nativeLogLevel"]>;
  profile?: (profile: PiProfile) => Promise<void>;
};

const labels: Record<SettingsSection, string> = {
  reading: "Reading and navigation",
  feedback: "Speech and sound",
  composer: "Composer",
  storage: "Session storage",
  logging: "Logging",
  profile: "Pi profile",
};

const invalidSettings = "Correct the invalid settings before saving.";
const loggingWarning = "Settings were saved, but the native logging level could not be updated.";

function clearEditedErrors<T, K extends keyof T>(
  previous: T,
  next: T,
  errors: Partial<Record<K, string>>,
) {
  const remaining = { ...errors };
  for (const key in remaining) {
    if (previous[key] !== next[key]) delete remaining[key];
  }
  return remaining;
}

export function useSettingsDraft(
  settings: Settings | undefined,
  available: boolean,
  actions: SettingsActions,
) {
  const [reading, setReading] = useState<ReadingDraft | null>(null);
  const [feedback, setFeedback] = useState<FeedbackDraft | null>(null);
  const [composer, setComposer] = useState<ComposerSendKey | null>(null);
  const [busySend, setBusySend] = useState<ComposerBusySend | null>(null);
  const [questionPresentation, setQuestionPresentation] = useState<QuestionPresentation | null>(
    null,
  );
  const [editLatestKey, setEditLatestKey] = useState<ComposerEditLatestKey | null>(null);
  const [questionContextExpanded, setQuestionContextExpanded] = useState<boolean | null>(null);
  const [storage, setStorage] = useState<string | null>(null);
  const [logging, setLogging] = useState<boolean | null>(null);
  const [fullPayload, setFullPayload] = useState<boolean | null>(null);
  const [profile, setProfile] = useState<PiProfile | null>(null);
  const [storageError, setStorageError] = useState("");
  const [readingErrors, setReadingErrors] = useState<ReadingErrors>({});
  const [feedbackErrors, setFeedbackErrors] = useState<FeedbackErrors>({});
  const [failure, setFailure] = useState("");
  const [warning, setWarning] = useState("");
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [invalidAttempt, setInvalidAttempt] = useState<SettingsSection[]>([]);
  const inFlight = useRef(false);
  const readingValue = reading ?? readingDraft(settings?.reading);
  const feedbackValue = feedback ?? feedbackDraft(settings?.feedback);
  const composerValue = composer ?? settings?.composer?.sendKey ?? "enter";
  const busySendValue = busySend ?? settings?.composer?.busySend ?? "steer";
  const questionPresentationValue =
    questionPresentation ?? settings?.composer?.questionPresentation ?? "modal";
  const editLatestKeyValue = editLatestKey ?? settings?.composer?.editLatestKey ?? "alt-up";
  const questionContextExpandedValue =
    questionContextExpanded ?? settings?.composer?.questionContextExpanded ?? true;
  const storageValue = storage ?? settings?.sessionRoots?.join("\n") ?? "";
  const loggingValue = logging ?? settings?.logging.debug ?? false;
  const fullPayloadValue =
    fullPayload ?? (loggingValue && (settings?.logging.fullPayload ?? false));
  const profileValue: PiProfile = profile ?? settings?.piProfile ?? { kind: "shared" };
  const dirty: SettingsSection[] = [];
  if (reading && JSON.stringify(reading) !== JSON.stringify(readingDraft(settings?.reading)))
    dirty.push("reading");
  if (feedback && JSON.stringify(feedback) !== JSON.stringify(feedbackDraft(settings?.feedback)))
    dirty.push("feedback");
  if (
    (composer !== null && composer !== (settings?.composer?.sendKey ?? "enter")) ||
    (busySend !== null && busySend !== (settings?.composer?.busySend ?? "steer")) ||
    (questionPresentation !== null &&
      questionPresentation !== (settings?.composer?.questionPresentation ?? "modal")) ||
    (questionContextExpanded !== null &&
      questionContextExpanded !== (settings?.composer?.questionContextExpanded ?? true)) ||
    (editLatestKey !== null && editLatestKey !== (settings?.composer?.editLatestKey ?? "alt-up"))
  )
    dirty.push("composer");
  if (storage !== null && storage !== (settings?.sessionRoots?.join("\n") ?? ""))
    dirty.push("storage");
  if (
    (logging !== null && logging !== (settings?.logging.debug ?? false)) ||
    (fullPayload !== null && fullPayload !== (settings?.logging.fullPayload ?? false))
  )
    dirty.push("logging");
  if (profile && !samePiProfile(profile, settings?.piProfile ?? { kind: "shared" }))
    dirty.push("profile");

  function discard() {
    setReading(null);
    setFeedback(null);
    setComposer(null);
    setBusySend(null);
    setQuestionPresentation(null);
    setEditLatestKey(null);
    setQuestionContextExpanded(null);
    setStorage(null);
    setLogging(null);
    setFullPayload(null);
    setProfile(null);
    setStorageError("");
    setReadingErrors({});
    setFeedbackErrors({});
    setFailure("");
    setWarning("");
  }

  async function save(sections: SettingsSection[]) {
    if (!available || !settings || inFlight.current || picking) return;
    const selected = sections.filter((section) => dirty.includes(section));
    if (!selected.length) return;
    const parsedReading = parseReadingDraft(readingValue);
    const parsedFeedback = parseFeedbackDraft(feedbackValue);
    if (selected.includes("reading")) setReadingErrors(parsedReading.errors);
    if (selected.includes("feedback")) setFeedbackErrors(parsedFeedback.errors);
    if (
      (selected.includes("reading") && !parsedReading.value) ||
      (selected.includes("feedback") && !parsedFeedback.value)
    ) {
      setFailure(invalidSettings);
      setInvalidAttempt(
        selected.filter(
          (section) =>
            (section === "reading" && !parsedReading.value) ||
            (section === "feedback" && !parsedFeedback.value),
        ),
      );
      toastForeground(invalidSettings, "error");
      return;
    }

    inFlight.current = true;
    setSaving(true);
    setFailure("");
    setWarning("");
    let active: SettingsSection | undefined;
    let nativeLoggingFailed = false;
    try {
      for (const section of selected) {
        active = section;
        switch (section) {
          case "reading":
            if (!parsedReading.value) throw new Error("Invalid reading settings.");
            await actions.accessibility({ kind: "reading", value: parsedReading.value });
            setReading(null);
            break;
          case "feedback":
            if (!parsedFeedback.value) throw new Error("Invalid speech and sound settings.");
            await actions.accessibility({ kind: "feedback", value: parsedFeedback.value });
            setFeedback(null);
            break;
          case "composer":
            if (questionContextExpanded !== null)
              await actions.composer(
                composerValue,
                busySend !== null ? busySendValue : undefined,
                questionPresentation !== null ? questionPresentationValue : undefined,
                editLatestKey !== null ? editLatestKeyValue : undefined,
                questionContextExpandedValue,
              );
            else if (editLatestKey !== null)
              await actions.composer(
                composerValue,
                busySend !== null ? busySendValue : undefined,
                questionPresentation !== null ? questionPresentationValue : undefined,
                editLatestKeyValue,
              );
            else if (questionPresentation !== null)
              await actions.composer(
                composerValue,
                busySend !== null ? busySendValue : undefined,
                questionPresentationValue,
              );
            else if (busySend !== null) await actions.composer(composerValue, busySendValue);
            else await actions.composer(composerValue);
            setComposer(null);
            setBusySend(null);
            setQuestionPresentation(null);
            setEditLatestKey(null);
            setQuestionContextExpanded(null);
            break;
          case "storage":
            setStorageError("");
            await actions.storage(storageValue.split(/\r?\n/).filter((root) => root.length > 0));
            setStorage(null);
            break;
          case "logging":
            nativeLoggingFailed =
              (await actions.logging(loggingValue, fullPayloadValue)) === "failed";
            setLogging(null);
            setFullPayload(null);
            break;
          case "profile":
            if (!actions.profile) throw new Error("Pi profile settings are unavailable.");
            await actions.profile(profileValue);
            setProfile(null);
            break;
        }
      }
      if (nativeLoggingFailed) {
        setWarning(loggingWarning);
        toastForeground(loggingWarning, "warning");
      } else
        toastForeground(
          selected.length === 1 && selected[0] === "composer"
            ? "Composer settings saved."
            : selected.length === 1 && selected[0] === "storage"
              ? "Session storage saved."
              : "Settings saved.",
          "success",
        );
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Cannot save settings.";
      const message = `Cannot save ${active ? labels[active] : "settings"}: ${detail}`;
      setFailure(message);
      toastForeground(message, "error");
      if (active === "storage" && error instanceof HttpError && error.code === "invalid-request") {
        setStorageError(detail);
        setInvalidAttempt(["storage"]);
      }
      if (nativeLoggingFailed) {
        setWarning(loggingWarning);
        toastForeground(loggingWarning, "warning");
      }
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return {
    reading: readingValue,
    setReading(this: void, value: ReadingDraft) {
      setReadingErrors(clearEditedErrors(readingValue, value, readingErrors));
      setReading(value);
    },
    feedback: feedbackValue,
    setFeedback(this: void, value: FeedbackDraft) {
      setFeedbackErrors(clearEditedErrors(feedbackValue, value, feedbackErrors));
      setFeedback(value);
    },
    composer: composerValue,
    setComposer,
    busySend: busySendValue,
    setBusySend,
    questionPresentation: questionPresentationValue,
    setQuestionPresentation,
    questionContextExpanded: questionContextExpandedValue,
    setQuestionContextExpanded,
    editLatestKey: editLatestKeyValue,
    setEditLatestKey,
    storage: storageValue,
    setStorage(this: void, value: string) {
      setStorageError("");
      setStorage(value);
    },
    storageError,
    logging: loggingValue,
    setLogging(this: void, enabled: boolean) {
      setLogging(enabled);
      if (!enabled) setFullPayload(false);
    },
    fullPayload: fullPayloadValue,
    setFullPayload,
    profile: profileValue,
    setProfile,
    readingErrors,
    feedbackErrors,
    failure:
      failure === invalidSettings &&
      !Object.keys(readingErrors).length &&
      !Object.keys(feedbackErrors).length
        ? ""
        : failure,
    warning,
    saving,
    picking,
    invalidAttempt,
    setPicking,
    dirty,
    labels,
    discard,
    save,
  };
}
