import { unlinkSync } from "node:fs";
import { isAbsolute } from "node:path";
import * as Pi from "@earendil-works/pi-coding-agent";
import {
  validateRenameSession,
  validateSelectionResponse,
  validateSessionDeletionAction,
  validateSessionVisits,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";
import { isErrorCode } from "../../storage/atomic-file";
import { createSessionManager, inspectSessionFile, samePath } from "../../pi/sessions/manager";
import type { createSessionVisits } from "../../pi/sessions/discovery/session-visits";

type SessionIdentity = { cwd: string; sessionFile: string; sessionId: string };

function assertSessionIdentity(update: SessionIdentity) {
  const header = inspectSessionFile(Pi, update.sessionFile);
  if (header.id !== update.sessionId || !samePath(header.cwd, update.cwd)) {
    throw new Error("The session identity or working directory changed.");
  }
}

function verifyDeletionTarget(
  conversation: ReturnType<typeof createConversation>,
  isPreparing: boolean,
  update: SessionIdentity,
  allowUnsaved = false,
) {
  if (!isAbsolute(update.cwd) || !isAbsolute(update.sessionFile)) {
    throw new Error("Session paths must be absolute.");
  }
  if (isPreparing) throw new Error("A conversation is already opening.");
  conversation.assertAdmission();
  try {
    assertSessionIdentity(update);
    return false;
  } catch (error) {
    if (!allowUnsaved || !isErrorCode(error, "ENOENT")) throw error;
    conversation.assertUnsavedDeletion(update.cwd, update.sessionFile, update.sessionId);
    return true;
  }
}

export function beginSessionDeletion(
  conversation: ReturnType<typeof createConversation>,
  isPreparing: boolean,
  update: SessionIdentity,
) {
  verifyDeletionTarget(conversation, isPreparing, update);
  return conversation.beginDeletion(update.sessionFile, update.sessionId);
}

export async function claimPreparedSessionDeletion(
  conversation: ReturnType<typeof createConversation>,
  isPreparing: () => boolean,
  update: SessionIdentity & { token: string },
  unsaved = false,
) {
  if (verifyDeletionTarget(conversation, isPreparing(), update, unsaved) !== unsaved)
    throw new Error("The session history state changed. Check the session before retrying.");
  conversation.claimDeletion(
    update.token,
    update.sessionFile,
    update.sessionId,
    update.cwd,
    unsaved,
  );
  try {
    if (verifyDeletionTarget(conversation, isPreparing(), update, unsaved) !== unsaved)
      throw new Error("The session history state changed. Check the session before retrying.");
    conversation.checkClaimedDeletion(update.token, update.sessionFile, update.sessionId);
    return update.token;
  } catch (error) {
    conversation.finishDeletion(update.token);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`The session may have stopped, but deletion could not start: ${message}`, {
      cause: error,
    });
  }
}

export function sessionRoutes(
  conversation: ReturnType<typeof createConversation>,
  reportError: (error: Error) => void,
  isPreparing: () => boolean,
  visits: ReturnType<typeof createSessionVisits>,
  completeDeleted: (token: string) => Promise<void>,
  selectedView: (controller: string | undefined) => string | null | undefined,
) {
  const app = new Hono();
  app.post("/deletion", async (context) => {
    let update: ReturnType<typeof validateSessionDeletionAction>;
    try {
      update = validateSessionDeletionAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid session deletion" } },
        400,
      );
    }
    try {
      if (update.action === "prepare") {
        const unsaved = verifyDeletionTarget(conversation, isPreparing(), update, true);
        const token = conversation.prepareDeletion(update.sessionFile, update.sessionId, unsaved);
        return context.json({ token, unsaved }, 202);
      }
      if (update.action === "status") {
        return context.json(conversation.deletionStatus(update.token));
      }
      if (update.action === "retry-cleanup") {
        conversation.assertAdmission();
        if (conversation.pendingDeletionCleanup() !== update.token)
          throw new Error("No session deletion cleanup is pending.");
        await completeDeleted(update.token);
        conversation.finishDeletion(update.token);
        return context.json({ ok: true });
      }
      if (update.action === "delete-permanently") {
        await claimPreparedSessionDeletion(conversation, isPreparing, update);
        let confirmed = false;
        let cleaned = false;
        try {
          try {
            unlinkSync(update.sessionFile);
            confirmed = true;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(
              `Permanent deletion could not be confirmed; the file may already be gone and any open work has stopped: ${message}`,
              { cause: error },
            );
          }
          try {
            await completeDeleted(update.token);
            cleaned = true;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`The session was permanently deleted. ${message}`, { cause: error });
          }
        } finally {
          if (!confirmed || cleaned) conversation.finishDeletion(update.token);
        }
        return context.json({ ok: true });
      }
      if (update.action === "discard-unsaved") {
        await claimPreparedSessionDeletion(conversation, isPreparing, update, true);
        await completeDeleted(update.token);
        conversation.finishDeletion(update.token);
        return context.json({ ok: true });
      }
      conversation.dismissDeletion(update.token);
      return context.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot manage session deletion.";
      return context.json({ error: { code: "deletion-operation-failed", message } }, 422);
    }
  });
  app.post("/rename", async (context) => {
    let update: ReturnType<typeof validateRenameSession>;
    try {
      update = validateRenameSession(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid session rename" } },
        400,
      );
    }
    if (!isAbsolute(update.cwd) || !isAbsolute(update.sessionFile)) {
      return context.json(
        { error: { code: "invalid-request", message: "Session paths must be absolute" } },
        400,
      );
    }
    if (isPreparing()) {
      return context.json(
        { error: { code: "conversation-open", message: "A conversation is already opening" } },
        409,
      );
    }
    try {
      conversation.assertAdmission();
      conversation.assertNotDeleting(update.sessionFile);
      if (!conversation.renameRetained(update.cwd, update.sessionFile, update.name)) {
        const manager = createSessionManager(Pi, update.cwd, update.sessionFile);
        conversation.assertNotDeleting(update.sessionFile, manager.getSessionId());
        manager.appendSessionInfo(update.name);
      }
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      return context.json(
        { error: { code: "session-rename-failed", message: failure.message } },
        422,
      );
    }
  });
  app.get("/selection", async (context) => {
    try {
      const controller = context.req.header("x-goldfinch-controller");
      const selectedId = selectedView(controller);
      if (
        !selectedId ||
        (selectedId &&
          !conversation.hasRetained(selectedId) &&
          conversation.snapshot().session?.sessionId !== selectedId)
      )
        return context.json(validateSelectionResponse({ selection: null }));
      const session = conversation.snapshot(selectedId).session;
      if (!session) return context.json(validateSelectionResponse({ selection: null }));
      if (!session?.sessionFile) throw new Error("The selected conversation has no session file.");
      const selection = {
        cwd: session.cwd,
        sessionFile: session.sessionFile,
        persistence: "uncertain" as const,
        draft: "",
      };
      return context.json(validateSelectionResponse({ selection }));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "selection-load-failed", message: failure.message } },
        500,
      );
    }
  });
  app.get("/visits", async (context) => {
    try {
      return context.json(validateSessionVisits({ visits: await visits.load() }));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "session-visits-load-failed", message: failure.message } },
        500,
      );
    }
  });
  return app;
}
