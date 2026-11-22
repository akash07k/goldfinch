import {
  validateHandoffDestination,
  validateHandoffRequest,
  validateStopConversation,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../../pi/conversation/conversation";

export function handoffRoutes(
  conversation: ReturnType<typeof createConversation>,
  refresh: () => Promise<void> | undefined,
  reportError: (error: Error) => void,
) {
  const app = new Hono();

  app.post("/handoff", async (context) => {
    let request: ReturnType<typeof validateHandoffRequest>;
    try {
      request = validateHandoffRequest(await context.req.json());
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid handoff" } }, 400);
    }
    try {
      return context.json(
        await conversation.startHandoff(request.sessionId, request.writer, request.instructions),
      );
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "handoff-failed", message: failure.message } }, 409);
    }
  });

  app.post("/handoff/cancel", async (context) => {
    let sessionId: string;
    try {
      ({ sessionId } = validateStopConversation(await context.req.json()));
    } catch {
      return context.json({ error: { code: "invalid-request", message: "Invalid session" } }, 400);
    }
    try {
      await conversation.cancelHandoff(sessionId);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "handoff-cancel-failed", message: failure.message } },
        409,
      );
    }
  });

  app.post("/handoff/destination", async (context) => {
    let request: ReturnType<typeof validateHandoffDestination>;
    try {
      request = validateHandoffDestination(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid handoff destination" } },
        400,
      );
    }
    try {
      const result = await conversation.startHandoffDestination(
        request.sessionId,
        {
          provider: request.continuation.provider,
          modelId: request.continuation.id,
          thinkingLevel: request.continuation.thinkingLevel,
        },
        async () => {},
        async () => {},
      );
      if (result.status === "cancelled") return context.json(result);
      void refresh();
      return context.json(result);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "handoff-destination-failed", message: failure.message } },
        409,
      );
    }
  });
  return app;
}
