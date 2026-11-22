import { validateSessionBranch } from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../../pi/conversation/conversation";
import { handoffRoutes } from "./handoff-routes";

export function branchRoutes(
  conversation: ReturnType<typeof createConversation>,
  refresh: () => Promise<void> | undefined,
  reportError: (error: Error) => void,
) {
  const app = new Hono();
  app.route("/", handoffRoutes(conversation, refresh, reportError));
  app.post("/branch", async (context) => {
    let request: ReturnType<typeof validateSessionBranch>;
    try {
      request = validateSessionBranch(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid session branch" } },
        400,
      );
    }
    try {
      const result = await conversation.startBranch(request, async () => {});
      if (result.status === "cancelled") return context.json(result);
      void refresh();
      return context.json({
        status: result.status,
        sessionId: result.sessionId,
        sessionFile: result.sessionFile,
        cwd: result.cwd,
        ...(result.selectedText !== undefined ? { selectedText: result.selectedText } : {}),
      });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json({ error: { code: "branch-failed", message: failure.message } }, 409);
    }
  });
  return app;
}
