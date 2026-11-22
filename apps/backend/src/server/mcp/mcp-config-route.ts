import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { validateMcpConfigRequest, type McpConfigRequest, type NotificationDraft } from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";
import { createMcpConfigManager } from "../../pi/mcp/mcp-config-manager";
import { McpConfigBusyError, McpConfigChangedError } from "../../pi/mcp/mcp-config-files";
import { McpConfigError } from "../../pi/mcp/mcp-config-validation";
import { FileTargetUnavailableError } from "../../storage/versioned-file";
import { managerProject, ManagerSelectionChangedError } from "../manager-project";

type Conversation = Pick<
  ReturnType<typeof createConversation>,
  "assertAdmission" | "hasRetained" | "snapshot" | "mcpSessionTrust"
>;

export function mcpConfigRoute(
  conversation: Conversation,
  agentDir = getAgentDir,
  selectedView?: (controller: string | undefined) => string | null | undefined,
  record: (entry: NotificationDraft) => void = () => {},
) {
  const app = new Hono();
  const manager = createMcpConfigManager(agentDir());

  app.post("/mcp-config", async (context) => {
    context.header("cache-control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: McpConfigRequest;
    try {
      request = validateMcpConfigRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid MCP configuration request." } },
        400,
      );
    }

    try {
      const controller = context.req.header("x-goldfinch-controller");
      const { cwd, sessionId, sessionTrust, assertCurrent } = managerProject(
        conversation,
        request.target,
        controller,
        selectedView,
        "MCP configuration",
      );
      if (request.action === "load")
        return context.json(await manager.load(request.target, cwd, sessionTrust, assertCurrent));
      await manager.save(request, cwd, sessionTrust, assertCurrent);
      record({
        source: "backend",
        kind: "success",
        message: `MCP ${request.target.scope} configuration saved. Reload sessions to apply changes.`,
        ...(sessionId && { sessionId }),
      });
      return context.json({ ok: true });
    } catch (error) {
      if (request.action === "save")
        record({
          source: "backend",
          kind: "error",
          message: `MCP ${request.target.scope} configuration save failed. Check configuration before retrying.`,
          ...(request.target.project?.kind === "selected" && {
            sessionId: request.target.project.sessionId,
          }),
        });
      if (
        error instanceof ManagerSelectionChangedError ||
        error instanceof McpConfigChangedError ||
        error instanceof McpConfigBusyError
      )
        return context.json(
          { error: { code: "mcp-config-conflict", message: error.message } },
          409,
        );
      if (error instanceof McpConfigError || error instanceof FileTargetUnavailableError)
        return context.json(
          { error: { code: "mcp-config-rejected", message: error.message } },
          409,
        );
      return context.json(
        {
          error: {
            code: "mcp-config-failed",
            message: "Cannot access MCP configuration. Check the files and project folder.",
          },
        },
        503,
      );
    }
  });
  return app;
}
