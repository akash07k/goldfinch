type JsonObject = Record<string, unknown>;
export type McpExposure = "codemode" | "codemode-deferred" | "deferred" | "direct" | "hidden";

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMcpServerDraft(text: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Server configuration must be valid JSON.");
  }
  if (!isObject(parsed)) throw new Error("Server configuration must be a JSON object.");
  return parsed;
}

export function newMcpServerDraft(kind: "stdio" | "http" | "override"): string {
  const config =
    kind === "stdio"
      ? { command: "", args: [], env: {} }
      : kind === "http"
        ? { url: "", headers: {} }
        : {};
  return JSON.stringify(config, null, 2);
}

export function setMcpServerField(
  text: string,
  field: "enabled" | "exposure",
  value: boolean | McpExposure | undefined,
): string {
  const config = parseMcpServerDraft(text);
  if (value === undefined) delete config[field];
  else config[field] = value;
  return JSON.stringify(config, null, 2);
}

export function setMcpToolExposure(
  text: string,
  name: string,
  exposure: McpExposure | undefined,
): string {
  if (!name) throw new Error("Enter the server's original tool name.");
  const config = parseMcpServerDraft(text);
  if (config.toolExposure !== undefined && !isObject(config.toolExposure))
    throw new Error("Tool exposure must be a JSON object.");
  const tools = new Map(Object.entries(config.toolExposure ?? {}));
  if (exposure === undefined) tools.delete(name);
  else tools.set(name, exposure);
  if (tools.size) config.toolExposure = Object.fromEntries(tools);
  else delete config.toolExposure;
  return JSON.stringify(config, null, 2);
}
