import {
  validateMcpSessionAction,
  validateMcpSessionResult,
  type NotificationDraft,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";

type Conversation = Pick<ReturnType<typeof createConversation>, "snapshot" | "mcpAction">;

export function mcpSessionRoute(
  conversation: Conversation,
  selectedView?: (controller: string | undefined) => string | null | undefined,
  record: (entry: NotificationDraft) => void = () => {},
) {
  const app = new Hono();

  app.post("/mcp-session", async (context) => {
    context.header("cache-control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: ReturnType<typeof validateMcpSessionAction>;
    try {
      request = validateMcpSessionAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid MCP session action." } },
        400,
      );
    }

    const selected = selectedView
      ? selectedView(context.req.header("x-goldfinch-controller"))
      : conversation.snapshot().session?.sessionId;
    if (selected !== request.sessionId)
      return context.json(
        { error: { code: "session-changed", message: "The selected conversation changed." } },
        409,
      );

    let result: Awaited<ReturnType<Conversation["mcpAction"]>>;
    try {
      result = await conversation.mcpAction(
        request.sessionId,
        request.action,
        "server" in request ? request.server : undefined,
      );
    } catch (error) {
      if (request.action !== "status")
        record({
          source: "backend",
          kind: "error",
          message: `MCP ${request.action} action failed or its result is uncertain. Check session status before retrying.`,
          sessionId: request.sessionId,
        });
      const message = error instanceof Error ? error.message : "The MCP action failed.";
      return context.json({ error: { code: "mcp-session-failed", message } }, 409);
    }
    let validated: ReturnType<typeof validateMcpSessionResult>;
    try {
      validated = validateMcpSessionResult(result);
    } catch {
      if (request.action !== "status")
        record({
          source: "backend",
          kind: "warning",
          message: `MCP ${request.action} action result is uncertain. Check session status.`,
          sessionId: request.sessionId,
        });
      return context.json(
        {
          error: {
            code: "mcp-result-invalid",
            message:
              "The MCP result was invalid. The action may have changed state; check before retrying.",
          },
        },
        500,
      );
    }
    if (request.action !== "status") {
      const level = validated.notices.some((notice) => notice.level === "error")
        ? "error"
        : validated.notices.some((notice) => notice.level === "warning")
          ? "warning"
          : "info";
      record({
        source: "backend",
        kind: level,
        message: `MCP ${request.action} action finished. Check session status for its result.`,
        sessionId: request.sessionId,
      });
    }
    return context.json(validated);
  });
  return app;
}
