import {
  validateConversationActionResult,
  validateSessionDeletionPreparation,
  validateSessionDeletionStatus,
  validateSettings,
  type RenameSession,
  type SessionDeletionAction,
} from "contracts";
import { postJson, requestJson } from "../../platform/http";

export async function saveSessionRoots(roots: string[]) {
  return validateSettings(
    await requestJson(
      "/api/settings/session-roots",
      "Cannot save session storage",
      postJson({ roots }),
    ),
  );
}

export async function renameSession(update: RenameSession) {
  return validateConversationActionResult(
    await requestJson("/api/conversation/rename", "Cannot rename session", postJson(update)),
  );
}

export async function prepareSessionDeletion(
  update: Omit<Extract<SessionDeletionAction, { action: "prepare" }>, "action">,
) {
  return validateSessionDeletionPreparation(
    await requestJson(
      "/api/conversation/deletion",
      "Cannot prepare session deletion",
      postJson({ action: "prepare", ...update }),
    ),
  );
}

export async function sessionDeletionStatus(token: string) {
  return validateSessionDeletionStatus(
    await requestJson(
      "/api/conversation/deletion",
      "Cannot check session deletion",
      postJson({ action: "status", token }),
    ),
  );
}

export async function dismissSessionDeletion(token: string) {
  return validateConversationActionResult(
    await requestJson(
      "/api/conversation/deletion",
      "Cannot dismiss session deletion",
      postJson({ action: "dismiss", token }),
    ),
  );
}

export async function retrySessionDeletionCleanup(token: string) {
  return validateConversationActionResult(
    await requestJson(
      "/api/conversation/deletion",
      "Cannot retry session deletion cleanup",
      postJson({ action: "retry-cleanup", token }),
    ),
  );
}

export async function deletePreparedSession(
  update: Omit<Extract<SessionDeletionAction, { action: "delete-permanently" }>, "action">,
) {
  return validateConversationActionResult(
    await requestJson(
      "/api/conversation/deletion",
      "Cannot delete session",
      postJson({ action: "delete-permanently", ...update }),
    ),
  );
}

export async function discardUnsavedSession(
  update: Omit<Extract<SessionDeletionAction, { action: "discard-unsaved" }>, "action">,
) {
  return validateConversationActionResult(
    await requestJson(
      "/api/conversation/deletion",
      "Cannot discard unsaved session",
      postJson({ action: "discard-unsaved", ...update }),
    ),
  );
}
