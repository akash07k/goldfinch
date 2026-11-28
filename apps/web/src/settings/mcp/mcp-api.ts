import {
  validateMcpConfigState,
  validateMcpSessionResult,
  type McpConfigRequest,
  type McpSessionAction,
} from "contracts";
import { postJson, requestJson } from "../../platform/http";

type Target = McpConfigRequest["target"];
type Save = Extract<McpConfigRequest, { action: "save" }>;

export async function loadMcpConfig(target: Target) {
  return validateMcpConfigState(
    await requestJson(
      "/api/settings/mcp-config",
      "Cannot load MCP configuration",
      postJson({ action: "load", target }),
    ),
  );
}

export async function saveMcpConfig(request: Save) {
  const result = await requestJson(
    "/api/settings/mcp-config",
    "Cannot save MCP configuration",
    postJson(request),
  );
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true)
    throw new Error("Cannot confirm the MCP configuration change.");
}

export async function runMcpAction(request: McpSessionAction) {
  const result = validateMcpSessionResult(
    await requestJson("/api/settings/mcp-session", "Cannot run MCP action", postJson(request)),
  );
  if (result.sessionId !== request.sessionId)
    throw new Error("The MCP result belongs to another conversation. Check before retrying.");
  return result;
}
