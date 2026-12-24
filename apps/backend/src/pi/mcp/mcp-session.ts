import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { mcpSignInUrl } from "contracts";
import {
  beginPreflight,
  hasPendingRequests,
  trackRuntimeOperation,
  type ConversationRuntime,
} from "../conversation/lifecycle/conversation-runtime";

export type McpSessionAction = "status" | "login" | "logout" | "reconnect";
export type McpSessionNotice = { level: "info" | "warning" | "error"; message: string };

export class McpSessionUnavailableError extends Error {}

export async function runMcpSessionAction(
  record: ConversationRuntime,
  action: McpSessionAction,
  server: string | undefined,
  publish: () => void,
) {
  const session = record.session;
  if (!session) throw new McpSessionUnavailableError("The selected conversation is unavailable.");
  if (server && /\s/u.test(server))
    throw new Error("Choose a server without whitespace in its name.");
  if (
    record.stopping ||
    record.navigating ||
    record.preflighting ||
    record.compacting ||
    record.compactionFlush ||
    record.reloading ||
    session.isCompacting ||
    !session.isIdle ||
    record.submissions.size ||
    record.operations.size ||
    record.modelChanges.size ||
    hasPendingRequests(record)
  )
    throw new Error("Wait for the current conversation activity to finish.");
  const command = session.extensionRunner.getCommand("mcp");
  if (
    !command ||
    command.sourceInfo.path !== "builtin:mcp" ||
    command.sourceInfo.source !== "builtin"
  )
    throw new McpSessionUnavailableError(
      "Pi's built-in MCP integration is unavailable or replaced.",
    );

  const finish = beginPreflight(record);
  const notices: McpSessionNotice[] = [];
  let pickerCancelled = false;
  const work = async () => {
    const base = session.extensionRunner.createCommandContext();
    const context: ExtensionCommandContext = Object.create(base);
    Object.defineProperty(context, "ui", {
      get() {
        const original = base.ui;
        const ui: ExtensionUIContext = Object.create(original);
        ui.select = async (title, options, dialogOptions) => {
          const choice = await original.select(title, options, dialogOptions);
          pickerCancelled ||= choice === undefined;
          return choice;
        };
        ui.notify = (message, level = "info") => {
          if (action === "login" && mcpSignInUrl(message) !== undefined) {
            original.notify(message, level);
          } else {
            notices.push({ message: stripVTControlCharacters(message), level });
          }
        };
        return ui;
      },
    });
    try {
      await command.handler(
        action === "status" ? "" : `${action}${server ? ` ${server}` : ""}`,
        context,
      );
    } catch (error) {
      if (action === "status") throw error;
      const message = stripVTControlCharacters(
        error instanceof Error ? error.message : String(error),
      );
      throw new Error(
        `The MCP action failed: ${message} State may have changed; check before retrying.`,
        {
          cause: error,
        },
      );
    }
    // A cancelled server picker leaves no notices; that is not a failure.
    if (!notices.length && !pickerCancelled)
      throw new Error("The MCP action returned no result. Check its state before retrying.");
    return {
      sessionId: record.manager.getSessionId(),
      notices,
      tools: session
        .getAllTools()
        .filter((tool) => tool.sourceInfo.path === "builtin:mcp")
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          exposure: tool.exposure,
          ...(tool.namespace ? { namespace: tool.namespace.name } : {}),
        })),
    };
  };
  try {
    publish();
    return await trackRuntimeOperation(record, work());
  } finally {
    finish();
    publish();
  }
}
