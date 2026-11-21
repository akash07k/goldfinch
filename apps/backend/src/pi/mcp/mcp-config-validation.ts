import { isMcpServerOverride, mcpNamespace, validateMcpServerConfig } from "@earendil-works/pi-mcp";

type JsonObject = Record<string, unknown>;

export class McpConfigError extends Error {}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new McpConfigError(message);
}

function validateExposure(name: string, value: JsonObject) {
  const allowed = new Set(["codemode", "codemode-deferred", "deferred", "direct", "hidden"]);
  const valid = (exposure: unknown) => typeof exposure === "string" && allowed.has(exposure);
  if (value.exposure !== undefined && !valid(value.exposure))
    fail(`Server "${name}" has an invalid exposure.`);
  if (value.toolExposure !== undefined) {
    if (!isObject(value.toolExposure) || !Object.values(value.toolExposure).every(valid))
      fail(`Server "${name}" has invalid tool exposures.`);
  }
}

function validateServer(name: string, value: unknown, project: boolean): JsonObject {
  const result = validateMcpServerConfig(name, value, {
    checkMetadataDocumentCallback: (callback) => {
      if (callback === undefined) return undefined;
      const url = new URL(callback);
      return url.hostname !== "[::1]" && url.pathname === "/callback"
        ? undefined
        : 'oauth.clientRegistration "cimd" requires a localhost or 127.0.0.1 /callback URL';
    },
  });
  if (result.kind === "invalid") fail(result.error);
  const config = result.config;
  validateExposure(name, config);
  if (result.kind === "http" && config.auth !== undefined) {
    if (!isObject(config.auth) || typeof config.auth.provider !== "string" || !config.auth.provider)
      fail(`Server "${name}" must specify an authentication provider.`);
    const url = new URL(result.config.url);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      fail(`Server "${name}" requires HTTPS for provider authentication.`);
    if (project)
      fail(`Server "${name}" cannot use provider authentication in project configuration.`);
  }
  return config;
}

function readServers(value: unknown): JsonObject {
  if (!isObject(value) || (value.mcpServers !== undefined && !isObject(value.mcpServers)))
    fail('MCP configuration must be an object with an "mcpServers" object.');
  if (value.autoEnableCodemode !== undefined && typeof value.autoEnableCodemode !== "boolean")
    fail("autoEnableCodemode must be a boolean.");
  return (value.mcpServers ?? {}) as JsonObject;
}

export function validateMcpConfigs(personal: unknown, project?: unknown): void {
  const effective = new Map<string, JsonObject>();
  const apply = (document: unknown, isProject: boolean) => {
    for (const [name, value] of Object.entries(readServers(document))) {
      if (isProject && isObject(value) && isMcpServerOverride(value)) {
        const base = effective.get(name);
        if (!base) fail(`Server "${name}" has no personal server to override.`);
        if (
          Object.keys(value).some((key) => !["enabled", "exposure", "toolExposure"].includes(key))
        )
          fail(`Server "${name}" has unsupported project override fields.`);
        effective.set(name, validateServer(name, { ...base, ...value }, false));
        continue;
      }
      const config = validateServer(name, value, isProject);
      const collision = [...effective.keys()].find(
        (other) => other !== name && mcpNamespace(other) === mcpNamespace(name),
      );
      if (collision) fail(`Server "${name}" conflicts with "${collision}".`);
      effective.set(name, config);
    }
  };
  apply(personal, false);
  if (project !== undefined) apply(project, true);
}
