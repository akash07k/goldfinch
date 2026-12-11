import { validateQuestionFormSubmission, validateQuestionRecoveryRecord } from "contracts";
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
  app.get("/question-recovery", async (context) => {
    context.header("Cache-Control", "no-store");
    try {
      return context.json(await conversation.questionRecovery());
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "question-recovery-failed", message: "Cannot load saved answers." } },
        500,
      );
    }
  });
  app.post("/question-recovery-dismiss", async (context) => {
    let record: ReturnType<typeof validateQuestionRecoveryRecord>;
    try {
      record = validateQuestionRecoveryRecord(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid saved answer." } },
        400,
      );
    }
    try {
      return context.json(await conversation.dismissQuestionRecovery(record));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "question-recovery-failed", message: "Cannot dismiss saved answer." } },
        409,
      );
    }
  });
  return app;
}
