import {
  validateHistoryLabel,
  validateHistoryNavigation,
  validateHistoryText,
  validateStopConversation,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";

export function historyRoutes(
  conversation: ReturnType<typeof createConversation>,
  reportError: (error: Error) => void,
) {
  const app = new Hono();

  app.post("/history", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      return context.json(conversation.history(sessionId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "history-failed", message: failure.message } }, 409);
    }
  });

  app.post("/history/text", async (context) => {
    let request: ReturnType<typeof validateHistoryText>;
    try {
      request = validateHistoryText(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid history entry" } },
        400,
      );
    }
    try {
      return context.json(conversation.historyText(request.sessionId, request.targetId));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "history-failed", message: failure.message } }, 409);
    }
  });

  app.post("/history/navigate", async (context) => {
    let request: ReturnType<typeof validateHistoryNavigation>;
    try {
      request = validateHistoryNavigation(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid history navigation" } },
        400,
      );
    }
    try {
      return context.json(await conversation.navigateHistory(request));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "history-failed", message: failure.message } }, 409);
    }
  });

  app.post("/history/stop", async (context) => {
    let request: ReturnType<typeof validateHistoryNavigation>;
    try {
      request = validateHistoryNavigation(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid history navigation" } },
        400,
      );
    }
    try {
      return context.json(
        await conversation.stopHistory(
          request,
          context.req.header("x-goldfinch-controller") ?? null,
        ),
      );
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "history-stop-failed", message: failure.message } },
        409,
      );
    }
  });

  app.post("/history/cancel", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      conversation.cancelHistory(sessionId);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "history-cancel-failed", message: failure.message } },
        409,
      );
    }
  });

  app.post("/history/label", async (context) => {
    let request: ReturnType<typeof validateHistoryLabel>;
    try {
      request = validateHistoryLabel(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid history label" } },
        400,
      );
    }
    try {
      return context.json(conversation.labelHistory(request));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "history-label-failed", message: failure.message } },
        409,
      );
    }
  });

  return app;
}
