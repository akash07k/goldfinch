import {
  validateAcknowledgeEditorAction,
  validateAcknowledgeRecall,
  validateClaimRecall,
  validateEditorActionClaim,
  validateCommandArgumentsRequest,
  validateCompactRequest,
  validateExportSessionRequest,
  validateImportSessionRequest,
  validateInputResponse,
  validateSessionPathsRequest,
  validateModelSelection,
  validatePromptConversation,
  validateStopConversation,
  validateSessionTrustRequest,
  validateSessionModelScopeRequest,
  validateThinkingSelection,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";
import { isErrorCode } from "../../storage/atomic-file";
import { withEditorOrigin } from "../../pi/extensions/editor-origin";
import { historyRoutes } from "./history-routes";

export function conversationRoutes(
  conversation: ReturnType<typeof createConversation>,
  reportError: (error: Error, source?: "conversation") => void,
  isRecallOwnerActive: (owner: string | null) => boolean = () => true,
) {
  const app = new Hono();

  app.use("*", async (context, next) => {
    await withEditorOrigin(context.req.header("x-goldfinch-controller") ?? null, async (finish) => {
      try {
        await next();
      } finally {
        finish();
      }
    });
  });

  app.post("/input", async (context) => {
    let response: ReturnType<typeof validateInputResponse>;
    try {
      response = validateInputResponse(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid input response" } },
        400,
      );
    }
    try {
      conversation.respond(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot answer the input request";
      return context.json({ error: { code: "input-response-rejected", message } }, 409);
    }
    return context.json({ ok: true });
  });

  app.post("/commands", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(conversation.commands(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "commands-failed", message: failure.message } }, 409);
    }
  });

  app.post("/assistant-text", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(conversation.assistantText(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "copy-failed", message: failure.message } }, 409);
    }
  });

  app.post("/stats", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(conversation.sessionStats(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "stats-failed", message: failure.message } }, 409);
    }
  });

  app.post("/changelog", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(await conversation.changelog(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "changelog-failed", message: failure.message } }, 409);
    }
  });

  app.post("/trust", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(conversation.trust(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "trust-failed", message: failure.message } }, 409);
    }
  });

  app.post("/trust/save", async (context) => {
    let request: ReturnType<typeof validateSessionTrustRequest>;
    try {
      request = validateSessionTrustRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid trust decision" } },
        400,
      );
    }
    try {
      conversation.saveTrust(request.sessionId, request.trusted);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "trust-failed", message: failure.message } }, 409);
    }
  });

  app.post("/compact", async (context) => {
    let request: ReturnType<typeof validateCompactRequest>;
    try {
      request = validateCompactRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid compaction" } },
        400,
      );
    }
    try {
      await conversation.compact(request.sessionId, request.instructions);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "compact-failed", message: failure.message } }, 409);
    }
  });

  app.post("/reload", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      await conversation.reload(sessionId);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "reload-failed", message: failure.message } }, 409);
    }
  });

  app.post("/export", async (context) => {
    let request: ReturnType<typeof validateExportSessionRequest>;
    try {
      request = validateExportSessionRequest(await context.req.json());
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid export" } }, 400);
    }
    try {
      return context.json(await conversation.exportSession(request));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (isErrorCode(error, "EEXIST"))
        return context.json(
          { error: { code: "export-exists", message: "File already exists." } },
          409,
        );
      reportError(failure);
      return context.json({ error: { code: "export-failed", message: failure.message } }, 409);
    }
  });

  app.post("/import/prepare", async (context) => {
    let request: ReturnType<typeof validateImportSessionRequest>;
    try {
      request = validateImportSessionRequest(await context.req.json());
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid import" } }, 400);
    }
    try {
      return context.json(conversation.prepareImport(request.sessionId, request.path));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "import-failed", message: failure.message } }, 409);
    }
  });

  app.post("/commands/arguments", async (context) => {
    let request: ReturnType<typeof validateCommandArgumentsRequest>;
    try {
      request = validateCommandArgumentsRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid command argument request" } },
        400,
      );
    }
    try {
      return context.json(await conversation.commandArguments(request));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "completion-failed", message: failure.message } }, 409);
    }
  });

  app.post("/paths", async (context) => {
    let request: ReturnType<typeof validateSessionPathsRequest>;
    try {
      request = validateSessionPathsRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid path suggestion request" } },
        400,
      );
    }
    try {
      return context.json(await conversation.paths(request));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "completion-failed", message: failure.message } }, 409);
    }
  });

  app.route("/", historyRoutes(conversation, reportError));

  return app;
}
