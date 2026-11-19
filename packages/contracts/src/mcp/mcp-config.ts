import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { json } from "../json.js";
import { providerDefaultsTargetSchema } from "../providers/provider-defaults.js";

const strict = { additionalProperties: false };
const text = Type.String({ minLength: 1 });
const config = Type.Record(Type.String(), json);
const revisions = Type.Object({ personal: text, project: Type.Union([text, Type.Null()]) }, strict);
const change = Type.Union([
  Type.Object(
    {
      action: Type.Literal("set"),
      server: text,
      path: Type.Array(Type.String()),
      value: json,
    },
    strict,
  ),
  Type.Object(
    { action: Type.Literal("remove"), server: text, path: Type.Array(Type.String()) },
    strict,
  ),
]);

export const mcpConfigRequestSchema = Type.Union([
  Type.Object({ action: Type.Literal("load"), target: providerDefaultsTargetSchema }, strict),
  Type.Object(
    {
      action: Type.Literal("save"),
      target: providerDefaultsTargetSchema,
      revisions,
      projectTrusted: Type.Union([Type.Boolean(), Type.Null()]),
      changes: Type.Array(change, { minItems: 1 }),
    },
    strict,
  ),
]);

export const mcpConfigStateSchema = Type.Object(
  {
    target: providerDefaultsTargetSchema,
    personalPath: text,
    projectPath: Type.Union([text, Type.Null()]),
    projectTrusted: Type.Union([Type.Boolean(), Type.Null()]),
    revisions,
    personal: config,
    project: Type.Union([config, Type.Null()]),
  },
  strict,
);

export type McpConfigRequest = Static<typeof mcpConfigRequestSchema>;
export type McpConfigState = Static<typeof mcpConfigStateSchema>;

export function validateMcpConfigRequest(value: unknown): McpConfigRequest {
  if (Value.Check(mcpConfigRequestSchema, value)) return value;
  throw new Error("Invalid MCP configuration request.");
}

export function validateMcpConfigState(value: unknown): McpConfigState {
  if (Value.Check(mcpConfigStateSchema, value)) return value;
  throw new Error("Invalid MCP configuration state.");
}
