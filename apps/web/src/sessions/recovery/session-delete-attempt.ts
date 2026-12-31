import { endDeletionDecision } from "../../platform/platform";
import { dismissSessionDeletion } from "../navigation/session-discovery";
import { toastForeground } from "../../feedback/foreground-toast";
import type { pauseDeletionDraft } from "./deletion-draft";
import type { DeletionTarget } from "./session-delete";
import { errorText } from "../../error-text";
import { HttpError } from "../../platform/http";

export type Phase =
  | "acquiring"
  | "confirm"
  | "settling"
  | "preparing"
  | "checking"
  | "shutdown"
  | "deleting"
  | "checking-cleanup"
  | "cleaning"
  | "canceling"
  | "error";

export type Attempt = {
  target: DeletionTarget;
  decision: Promise<string>;
  release?: Promise<void>;
  draft?: ReturnType<typeof pauseDeletionDraft>;
  token?: string;
  dismissal?: Promise<void>;
  started: boolean;
  preparing: boolean;
  deleted: boolean;
  canceledOrAborted?: boolean;
  decisionFailed: boolean;
  cancelled: boolean;
  executing: boolean;
  unsaved?: boolean;
  recoverySaved?: boolean;
};

export function releaseDecision(attempt: Attempt) {
  return (attempt.release ??= attempt.decision.then((id) => endDeletionDecision(id)));
}

export function isDefiniteUnsavedRejection(attempt: Attempt, failure: unknown) {
  return (
    attempt.unsaved &&
    failure instanceof HttpError &&
    failure.status === 422 &&
    failure.code === "deletion-operation-failed"
  );
}

export function canDismissDeletion(phase: Phase) {
  return (
    phase === "acquiring" ||
    phase === "confirm" ||
    phase === "checking" ||
    phase === "shutdown" ||
    phase === "error"
  );
}

export function dismissReservation(attempt: Attempt) {
  const token = attempt.token;
  if (!token) return Promise.resolve();
  return (attempt.dismissal ??= dismissSessionDeletion(token).then(() => {
    if (attempt.token === token) attempt.token = undefined;
  }));
}

export function clearRecovery(
  attempt: Attempt,
  clear: (token: string) => void,
  token = attempt.token,
) {
  if (!attempt.recoverySaved || !token) return;
  try {
    clear(token);
    attempt.recoverySaved = false;
  } catch (failure) {
    toastForeground(`Cannot remove the deletion recovery record: ${errorText(failure)}`, "error");
  }
}
