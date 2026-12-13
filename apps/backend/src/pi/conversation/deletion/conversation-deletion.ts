import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isErrorCode } from "../../../storage/atomic-file";
import type { ConversationRuntime } from "../lifecycle/conversation-runtime";
import { releaseConversationRuntime } from "../lifecycle/conversation-stop";
import {
  assertRetainedHistory,
  hasConversationMessages,
  hasUsage,
  samePath,
} from "../../sessions/manager";

type Reservation = {
  sessionFile: string;
  sessionId: string;
  cwd?: string;
  token: string;
  unsaved: boolean;
  status: "pending" | "ready" | "failed" | "executing" | "cleaning" | "cleanup-failed";
  dismissed: boolean;
  message?: string;
};

export function createSessionDeletion(
  retained: Map<string, ConversationRuntime>,
  assertAdmission: () => void,
  publish: () => void,
  reportDismissedFailure: (sessionId: string, message: string) => void,
  hasPendingRecall: (sessionId: string) => boolean,
  assertEditorUpdatesSettled: (sessionId: string) => void,
) {
  let deletion: Reservation | undefined;
  let cleanup: ReturnType<typeof Promise.withResolvers<void>> | undefined;

  function assertRecallsSettled(sessionId: string) {
    if (hasPendingRecall(sessionId)) {
      throw new Error("Resolve the session's recalled messages before deleting it.");
    }
  }

  function assertNotDeleting(sessionFile: string, sessionId?: string) {
    if (
      deletion &&
      (samePath(deletion.sessionFile, sessionFile) || deletion.sessionId === sessionId)
    ) {
      throw new Error("Session deletion is in progress.");
    }
  }

  function beginDeletion(sessionFile: string, sessionId: string) {
    const record = findRetained(sessionFile, sessionId);
    if (record) throw new Error("Restart Goldfinch before deleting a retained session.");
    return reserve(sessionFile, sessionId).token;
  }

  function findRetained(sessionFile: string, sessionId: string) {
    return [...retained.values()].find((record) => {
      const file = record.manager.getSessionFile();
      return record.manager.getSessionId() === sessionId || (file && samePath(file, sessionFile));
    });
  }

  function assertUnsavedDeletion(cwd: string, sessionFile: string, sessionId: string) {
    const record = findRetained(sessionFile, sessionId);
    const file = record?.manager.getSessionFile();
    if (
      !record ||
      !file ||
      !samePath(file, sessionFile) ||
      record.manager.getSessionId() !== sessionId ||
      !samePath(record.manager.getCwd(), cwd) ||
      record.existedAtOpen ||
      hasConversationMessages(record.manager) ||
      hasUsage(record.manager)
    ) {
      throw new Error("Cannot confirm that this session has no saved history.");
    }
    assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    try {
      statSync(sessionFile);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return;
      throw error;
    }
    throw new Error("The session history file appeared. Check the session before retrying.");
  }

  function reserve(sessionFile: string, sessionId: string, unsaved = false) {
    assertAdmission();
    if (deletion) throw new Error("A session deletion is already in progress.");
    if (!sessionId) throw new Error("The session deletion identity is missing.");
    deletion = {
      sessionFile,
      sessionId,
      token: randomUUID(),
      unsaved,
      status: "ready",
      dismissed: false,
    };
    return deletion;
  }

  function prepareDeletion(sessionFile: string, sessionId: string, unsaved = false) {
    assertRecallsSettled(sessionId);
    assertEditorUpdatesSettled(sessionId);
    const record = findRetained(sessionFile, sessionId);
    if (record) {
      const file = record.manager.getSessionFile();
      if (!file || !samePath(file, sessionFile) || record.manager.getSessionId() !== sessionId) {
        throw new Error("The session is retained with a different identity.");
      }
      if (record.status === "failed" && record.release) {
        throw new Error("The session could not be safely released. Restart before retrying.");
      }
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    }
    const reservation = reserve(sessionFile, sessionId, unsaved);
    if (!record) return reservation.token;
    reservation.status = "pending";
    const release = releaseConversationRuntime(record);
    publish();
    void release.then(
      (errors) => {
        record.session = undefined;
        record.status = "closed";
        if (errors.length) {
          reservation.status = "failed";
          reservation.message = `The session stopped, but extension shutdown failed: ${errors
            .map((error) => error.error)
            .join("; ")}`;
          record.diagnostics.push({ type: "error", message: reservation.message });
        } else {
          reservation.status = "ready";
        }
        settle(reservation);
      },
      (error: unknown) => {
        record.session = undefined;
        record.status = "failed";
        reservation.status = "failed";
        reservation.message = `The session may have stopped, but could not be safely released: ${
          error instanceof Error ? error.message : String(error)
        }. Restart before retrying.`;
        record.diagnostics.push({ type: "error", message: reservation.message });
        settle(reservation);
      },
    );
    return reservation.token;
  }

  function settle(reservation: Reservation) {
    if (reservation.dismissed) {
      deletion = undefined;
      if (reservation.message)
        reportDismissedFailure(
          reservation.sessionId,
          `Deletion of ${reservation.sessionFile}: ${reservation.message}`,
        );
    }
    publish();
  }

  function deletionStatus(token: string) {
    if (!deletion || deletion.token !== token || deletion.dismissed) {
      throw new Error("Invalid session deletion.");
    }
    return { status: deletion.status, ...(deletion.message ? { message: deletion.message } : {}) };
  }

  function dismissDeletion(token: string) {
    if (
      !deletion ||
      deletion.token !== token ||
      deletion.dismissed ||
      deletion.status === "executing" ||
      deletion.status === "cleaning" ||
      deletion.status === "cleanup-failed"
    ) {
      throw new Error("Invalid session deletion.");
    }
    deletion.dismissed = true;
    if (deletion.status !== "pending") deletion = undefined;
  }

  function finishableDeletion(token: string) {
    if (
      !deletion ||
      deletion.token !== token ||
      (deletion.status !== "ready" &&
        deletion.status !== "executing" &&
        deletion.status !== "cleaning" &&
        deletion.status !== "cleanup-failed") ||
      deletion.dismissed
    )
      throw new Error("Invalid session deletion.");
    return deletion;
  }

  function claimDeletion(
    token: string,
    sessionFile: string,
    sessionId: string,
    cwd?: string,
    unsaved = false,
  ) {
    const reservation = finishableDeletion(token);
    if (reservation.status !== "ready") throw new Error("Invalid session deletion.");
    if (!samePath(reservation.sessionFile, sessionFile) || reservation.sessionId !== sessionId) {
      throw new Error("The session deletion identity changed.");
    }
    if (reservation.unsaved !== unsaved) throw new Error("The session deletion method changed.");
    assertAdmission();
    reservation.cwd = cwd;
    reservation.status = "executing";
  }

  function deletionTarget(token: string) {
    const reservation = finishableDeletion(token);
    if (
      reservation.status !== "executing" &&
      reservation.status !== "cleaning" &&
      reservation.status !== "cleanup-failed"
    )
      throw new Error("Invalid session deletion.");
    return {
      sessionFile: reservation.sessionFile,
      sessionId: reservation.sessionId,
      cwd: reservation.cwd,
    };
  }

  function beginDeletionCleanup(token: string) {
    const reservation = finishableDeletion(token);
    if (reservation.status !== "executing" && reservation.status !== "cleanup-failed")
      throw new Error("Session deletion cleanup is already in progress.");
    reservation.status = "cleaning";
    reservation.message = undefined;
    cleanup = Promise.withResolvers<void>();
  }

  function deletionCleanupFailed(token: string, message: string) {
    deletionTarget(token);
    if (!deletion) throw new Error("Invalid session deletion.");
    deletion.status = "cleanup-failed";
    deletion.message = message;
    cleanup?.resolve();
    cleanup = undefined;
    publish();
  }

  function checkClaimedDeletion(token: string, sessionFile: string, sessionId: string) {
    const reservation = finishableDeletion(token);
    if (reservation.status !== "executing") throw new Error("Invalid session deletion.");
    if (!samePath(reservation.sessionFile, sessionFile) || reservation.sessionId !== sessionId) {
      throw new Error("The session deletion identity changed.");
    }
    assertAdmission();
    assertRecallsSettled(sessionId);
    assertEditorUpdatesSettled(sessionId);
    const record = findRetained(sessionFile, sessionId);
    if (record) {
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    }
  }

  function forgetDeleted(token: string) {
    const reservation = deletionTarget(token);
    try {
      statSync(reservation.sessionFile);
    } catch (error) {
      if (!isErrorCode(error, "ENOENT")) throw error;
      const record = findRetained(reservation.sessionFile, reservation.sessionId);
      if (record) {
        const file = record.manager.getSessionFile();
        if (
          !file ||
          !samePath(file, reservation.sessionFile) ||
          record.manager.getSessionId() !== reservation.sessionId ||
          record.status !== "closed"
        ) {
          throw new Error(
            "The deleted session has a different retained identity or is not closed.",
          );
        }
        retained.delete(reservation.sessionId);
      }
      return record;
    }
    throw new Error("The deleted session file exists again; its runtime was preserved.");
  }

  function finishDeletion(token: string) {
    finishableDeletion(token);
    deletion = undefined;
    cleanup?.resolve();
    cleanup = undefined;
  }

  return {
    assertNotDeleting,
    assertUnsavedDeletion,
    beginDeletion,
    prepareDeletion,
    deletionStatus,
    dismissDeletion,
    claimDeletion,
    deletionTarget,
    checkClaimedDeletion,
    hasPendingDeletionShutdown: () => deletion?.status === "pending",
    pendingDeletionCleanup: () =>
      deletion?.status === "cleanup-failed" ? deletion.token : undefined,
    isDeletionCleanup: (token: string) =>
      deletion?.token === token &&
      (deletion.status === "cleaning" || deletion.status === "cleanup-failed"),
    waitForDeletionCleanup: () => cleanup?.promise,
    beginDeletionCleanup,
    deletionCleanupFailed,
    forgetDeleted,
    finishDeletion,
  };
}
