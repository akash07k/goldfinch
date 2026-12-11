import { validateQuestionFormSubmission } from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";

export function questionRoutes(
  conversation: ReturnType<typeof createConversation>,
  reportError: (error: Error, source?: "conversation") => void,
) {
  const app = new Hono();
  app.post("/question-response", async (context) => {
    let submission: ReturnType<typeof validateQuestionFormSubmission>;
    try {
      submission = validateQuestionFormSubmission(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid question response" } },
        400,
      );
    }
    try {
      return context.json(await conversation.respondQuestion(submission));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "question-response-rejected", message: failure.message } },
        409,
      );
    }
  });
  return app;
}
