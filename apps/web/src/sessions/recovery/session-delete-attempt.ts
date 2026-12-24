import { endDeletionDecision } from "../../platform/platform";
import { dismissSessionDeletion } from "../navigation/session-discovery";
import { toastForeground } from "../../feedback/foreground-toast";
import type { pauseDeletionDraft } from "./deletion-draft";
import type { DeletionTarget } from "./session-delete";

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

export function detail(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

export function releaseDecision(attempt: Attempt) {
  return (attempt.release ??= attempt.decision.then((id) => endDeletionDecision(id)));
}

export function dismissReservation(attempt: Attempt) {
  const token = attempt.token;
  if (!token) return Promise.resolve();
  return (attempt.dismissal ??= dismissSessionDeletion(token).then(() => {
    if (attempt.token === token) attempt.token = undefined;
  }));
}

export function clearRecovery(attempt: Attempt, clear: (token: string) => void) {
  if (!attempt.recoverySaved || !attempt.token) return;
  try {
    clear(attempt.token);
    attempt.recoverySaved = false;
  } catch (failure) {
    toastForeground(`Cannot remove the deletion recovery record: ${detail(failure)}`, "error");
  }
}
