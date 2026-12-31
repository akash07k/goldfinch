import { validateTranscriptPageRequest, validateTranscriptPageResult } from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";

export function transcriptRoutes(
  conversation: ReturnType<typeof createConversation>,
  reportError: (error: Error) => void,
) {
  const app = new Hono();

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

  return app;
}
