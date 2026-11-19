import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const strict = { additionalProperties: false };
const sessionId = Type.String({ minLength: 1 });
const server = Type.String({ minLength: 1, pattern: "^\\S+$" });

export const mcpSessionActionSchema = Type.Union([
  Type.Object({ sessionId, action: Type.Literal("status") }, strict),
  Type.Object(
    {
      sessionId,
      action: Type.Union([
        Type.Literal("login"),
        Type.Literal("logout"),
        Type.Literal("reconnect"),
      ]),
      server: Type.Optional(server),
    },
    strict,
  ),
]);

export const mcpSessionResultSchema = Type.Object(
  {
    sessionId,
    notices: Type.Array(
      Type.Object(
        {
          level: Type.Union([Type.Literal("info"), Type.Literal("warning"), Type.Literal("error")]),
          message: Type.String(),
        },
        strict,
      ),
    ),
    tools: Type.Array(
      Type.Object(
        {
          name: Type.String(),
          description: Type.String(),
          exposure: Type.Union([
            Type.Literal("direct"),
            Type.Literal("model-only"),
            Type.Literal("codemode"),
            Type.Literal("deferred"),
            Type.Literal("hidden"),
          ]),
          namespace: Type.Optional(Type.String()),
        },
        strict,
      ),
    ),
  },
  strict,
);

export type McpSessionAction = Static<typeof mcpSessionActionSchema>;
export type McpSessionResult = Static<typeof mcpSessionResultSchema>;

export function mcpSignInUrl(message: string): string | undefined {
  const marker = " in your browser:\n";
  if (!message.startsWith('Sign in to MCP server "')) return;
  const offset = message.indexOf(marker);
  if (offset < 0) return;
  return message.slice(offset + marker.length).trim();
}

export function validateMcpSessionAction(value: unknown): McpSessionAction {
  if (Value.Check(mcpSessionActionSchema, value)) return value;
  throw new Error("Invalid MCP session action.");
}

export function validateMcpSessionResult(value: unknown): McpSessionResult {
  if (Value.Check(mcpSessionResultSchema, value)) return value;
  throw new Error("Invalid MCP session result.");
}
