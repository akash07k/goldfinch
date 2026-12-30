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
  validateTranscriptPageRequest,
  validateTranscriptPageResult,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";
import { isErrorCode } from "../../storage/atomic-file";
import { withEditorOrigin } from "../../pi/extensions/editor-origin";
import { historyRoutes } from "./history-routes";
import { questionRoutes } from "./question-routes";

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

  app.route("/", questionRoutes(conversation, reportError));

  app.post("/transcript-page", async (context) => {
    let request: ReturnType<typeof validateTranscriptPageRequest>;
    try {
      request = validateTranscriptPageRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid transcript page" } },
        400,
      );
    }
    try {
      return context.json(
        validateTranscriptPageResult(
          conversation.transcriptPage(
            request.sessionId,
            request.anchor,
            request.end,
            request.limit,
            request.direction === "newer",
          ),
        ),
      );
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "transcript-page-failed", message: failure.message } },
        409,
      );
    }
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

  app.post("/clear", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      await conversation.clearContext(sessionId);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "clear-failed", message: failure.message } }, 409);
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

  app.post("/models", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(await conversation.catalog(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "models-failed", message: failure.message } }, 409);
    }
  });

  app.post("/models/scope", async (context) => {
    let request: ReturnType<typeof validateSessionModelScopeRequest>;
    try {
      request = validateSessionModelScopeRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid model scope" } },
        400,
      );
    }
    try {
      await conversation.setScope(request);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "model-scope-failed", message: failure.message } }, 409);
    }
  });

  app.post("/model", async (context) => {
    let request: ReturnType<typeof validateModelSelection>;
    try {
      request = validateModelSelection(await context.req.json());
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid model" } }, 400);
    }
    try {
      await conversation.selectModel(request);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "model-failed", message: failure.message } }, 409);
    }
  });

  app.post("/thinking", async (context) => {
    let request: ReturnType<typeof validateThinkingSelection>;
    try {
      request = validateThinkingSelection(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid thinking level" } },
        400,
      );
    }
    try {
      return context.json(conversation.selectThinking(request));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "thinking-failed", message: failure.message } }, 409);
    }
  });

  app.post("/thinking/cycle", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(conversation.cycleThinking(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "thinking-failed", message: failure.message } }, 409);
    }
  });

  app.post("/recall", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid queue recall request" } },
        400,
      );
    }
    try {
      return context.json({
        ok: true,
        count: conversation.recallQueues(
          sessionId,
          context.req.header("x-goldfinch-controller") ?? null,
        ),
      });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "recall-failed", message: failure.message } }, 409);
    }
  });

  app.post("/recall/claim", async (context) => {
    let request: ReturnType<typeof validateClaimRecall>;
    try {
      request = validateClaimRecall(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid queue recall claim" } },
        400,
      );
    }
    return context.json({
      status: conversation.claimRecall(
        request.sessionId,
        request.id,
        context.req.header("x-goldfinch-controller") ?? null,
        request.review,
        isRecallOwnerActive,
      ),
    });
  });

  app.post("/recall/acknowledge", async (context) => {
    let request: ReturnType<typeof validateAcknowledgeRecall>;
    try {
      request = validateAcknowledgeRecall(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid recall acknowledgement" } },
        400,
      );
    }
    try {
      conversation.acknowledgeRecall(
        request.sessionId,
        request.id,
        context.req.header("x-goldfinch-controller") ?? null,
      );
      return context.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot acknowledge queue recall";
      return context.json({ error: { code: "recall-claim-rejected", message } }, 409);
    }
  });

  app.post("/editor/claim", async (context) => {
    let request: ReturnType<typeof validateEditorActionClaim>;
    try {
      request = validateEditorActionClaim(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid editor claim" } },
        400,
      );
    }
    try {
      return context.json({
        status: conversation.claimEditorAction(
          request.sessionId,
          request.id,
          context.req.header("x-goldfinch-controller") ?? null,
          request.review,
          isRecallOwnerActive,
        ),
      });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "editor-failed", message: failure.message } }, 409);
    }
  });

  app.post("/editor/acknowledge", async (context) => {
    let request: ReturnType<typeof validateAcknowledgeEditorAction>;
    try {
      request = validateAcknowledgeEditorAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid editor acknowledgement" } },
        400,
      );
    }
    try {
      conversation.acknowledgeEditorAction(
        request,
        context.req.header("x-goldfinch-controller") ?? null,
      );
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "editor-failed", message: failure.message } }, 409);
    }
  });

  app.get("/editor/quit-token", (context) => {
    try {
      return context.json({ token: conversation.editorQuitToken() });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "editor-failed", message: failure.message } }, 409);
    }
  });

  app.post("/editor/finish-quit", async (context) => {
    const body: unknown = await context.req.json().catch(() => undefined);
    if (
      typeof body !== "object" ||
      body === null ||
      !("token" in body) ||
      typeof body.token !== "string"
    )
      return context.json(
        { error: { code: "invalid-request", message: "Invalid Quit token" } },
        400,
      );
    try {
      conversation.finishEditorQuit(body.token);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "editor-failed", message: failure.message } }, 409);
    }
  });

  app.post("/stop", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid Stop request" } },
        400,
      );
    }
    if (!conversation.hasRetained(sessionId)) {
      return context.json(
        { error: { code: "conversation-not-open", message: "The conversation is no longer open" } },
        409,
      );
    }
    try {
      const recallId = await conversation.stop(
        sessionId,
        context.req.header("x-goldfinch-controller") ?? null,
      );
      return context.json({ ok: true, ...(recallId ? { recallId } : {}) });
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
      return context.json(
        { error: { code: "stop-failed", message: "Cannot stop the conversation" } },
        500,
      );
    }
  });

  app.post("/prompt", async (context) => {
    let request: ReturnType<typeof validatePromptConversation>;
    try {
      request = validatePromptConversation(await context.req.json());
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid prompt" } }, 400);
    }

    let finish!: (error: string | null) => void;
    const acceptance = new Promise<string | null>((resolve) => {
      finish = resolve;
    });
    let accepted = false;
    let pending: Promise<void>;
    try {
      const onAccepted = () => {
        accepted = true;
        finish(null);
      };
      pending = withEditorOrigin(
        context.req.header("x-goldfinch-controller") ?? null,
        (finishOrigin) => {
          try {
            const result = conversation.prompt(
              request.sessionId,
              request.text,
              () => {
                finishOrigin();
                onAccepted();
              },
              request.mode,
              request.attachments,
            );
            void result.then(finishOrigin, finishOrigin);
            return result;
          } catch (error) {
            finishOrigin();
            throw error;
          }
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot send the prompt";
      return context.json({ error: { code: "prompt-rejected", message } }, 409);
    }
    void pending.then(
      () => {
        if (!accepted) finish("Prompt stopped before it was sent.");
      },
      (error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (!accepted) {
          finish(failure.message);
          return;
        }
        reportError(failure, "conversation");
      },
    );
    const failure = await acceptance;
    if (failure !== null) {
      return context.json({ error: { code: "prompt-rejected", message: failure } }, 409);
    }
    return context.json({ ok: true }, 202);
  });

  return app;
}
