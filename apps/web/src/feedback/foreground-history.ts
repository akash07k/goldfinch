import {
  foregroundSequenceSnapshot,
  initializeForegroundSequence,
  reserveForegroundSequence,
} from "./foreground-sequence";

export type ForegroundDetails =
  | { title: string; fields: { label: string; value: string }[] }
  | { title: string; text: string };

type Announcement = { message: string; details?: ForegroundDetails };
let latest: Announcement | undefined;
let pending = Promise.resolve();
let writeFailure: { error: unknown; order: bigint } | undefined;
let writeOrder = 0n;
let sequenceFailure: { error: unknown } | undefined;
let reportError = (message: string) => console.error(message);

export function onHistoryError(report: (message: string) => void) {
  reportError = report;
  const failure = sequenceFailure ?? writeFailure;
  if (failure) reportHistoryError(failure.error);
  return () => {
    reportError = (message) => console.error(message);
  };
}

export function reportHistoryError(error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  reportError(`Announcement history unavailable: ${detail}`);
}

export async function initializeForegroundHistory() {
  try {
    await initializeForegroundSequence();
    const recovered = Boolean(sequenceFailure);
    sequenceFailure = undefined;
    if (recovered && !writeFailure) reportError("");
  } catch (error) {
    sequenceFailure = { error };
    reportHistoryError(error);
    throw error;
  }
}

export function rememberForeground(message: string, details?: ForegroundDetails) {
  latest = { message, details };
  const core = typeof window === "undefined" ? undefined : window.__TAURI__?.core;
  if (!core) return;
  const order = ++writeOrder;
  let identity: { document: string; sequence: string };
  try {
    identity = reserveForegroundSequence();
  } catch (error) {
    writeFailure = { error, order };
    reportHistoryError(error);
    return;
  }
  pending = pending.then(async () => {
    try {
      await core.invoke("plugin:desktop|feedback_remember_ordered", {
        ...identity,
        message,
        details: details ?? null,
      });
      if (writeFailure && writeFailure.order <= order) {
        writeFailure = undefined;
        if (!sequenceFailure) reportError("");
      }
    } catch (error) {
      if (!writeFailure || writeFailure.order <= order) {
        writeFailure = { error, order };
        reportHistoryError(error);
      }
    }
  });
}

export async function latestForeground(): Promise<Announcement | undefined> {
  const core = typeof window === "undefined" ? undefined : window.__TAURI__?.core;
  if (!core) return latest;
  await pending;
  if (sequenceFailure) throw sequenceFailure.error;
  if (writeFailure) throw writeFailure.error;
  const value: unknown = await core.invoke("plugin:desktop|feedback_latest");
  if (value === null) return undefined;
  if (
    typeof value !== "object" ||
    value === null ||
    !("message" in value) ||
    typeof value.message !== "string" ||
    !value.message ||
    !("details" in value)
  )
    throw new Error("Invalid announcement history response.");
  const details = value.details;
  if (details === null) return { message: value.message };
  if (
    typeof details !== "object" ||
    details === null ||
    !("title" in details) ||
    typeof details.title !== "string"
  )
    throw new Error("Invalid announcement details.");
  if ("text" in details && typeof details.text === "string")
    return { message: value.message, details: { title: details.title, text: details.text } };
  if (
    "fields" in details &&
    Array.isArray(details.fields) &&
    details.fields.every(
      (field: unknown) =>
        typeof field === "object" &&
        field !== null &&
        "label" in field &&
        typeof field.label === "string" &&
        "value" in field &&
        typeof field.value === "string",
    )
  )
    return { message: value.message, details: { title: details.title, fields: details.fields } };
  throw new Error("Invalid announcement details.");
}

export async function foregroundHistoryBarrier() {
  const identity = foregroundSequenceSnapshot();
  await pending;
  if (sequenceFailure) throw sequenceFailure.error;
  if (writeFailure) throw writeFailure.error;
  return identity;
}
