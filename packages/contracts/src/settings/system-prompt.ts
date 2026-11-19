import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const strict = { additionalProperties: false };
const selection = {
  scope: Type.Union([Type.Literal("global"), Type.Literal("project")]),
  file: Type.Union([Type.Literal("replacement"), Type.Literal("append")]),
  sessionId: Type.Optional(Type.String({ minLength: 1 })),
};
const requestSchema = Type.Union([
  Type.Object({ ...selection, action: Type.Literal("load") }, strict),
  Type.Object(
    {
      ...selection,
      action: Type.Literal("save"),
      revision: Type.String({ minLength: 1 }),
      content: Type.String(),
    },
    strict,
  ),
  Type.Object(
    { ...selection, action: Type.Literal("remove"), revision: Type.String({ minLength: 1 }) },
    strict,
  ),
]);
const resultSchema = Type.Object(
  {
    ...selection,
    path: Type.String({ minLength: 1 }),
    revision: Type.String({ minLength: 1 }),
    content: Type.Union([Type.String(), Type.Null()]),
    linked: Type.Boolean(),
    activeTrusted: Type.Union([Type.Boolean(), Type.Null()]),
  },
  strict,
);
const effectiveRequestSchema = Type.Object({ sessionId: Type.String({ minLength: 1 }) }, strict);
const effectiveResultSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    text: Type.String(),
    readAt: Type.Integer({ minimum: 0, maximum: 8640000000000000 }),
  },
  strict,
);

export type SystemPromptRequest = Static<typeof requestSchema>;
export type SystemPromptResult = Static<typeof resultSchema>;
export type EffectiveSystemPrompt = Static<typeof effectiveResultSchema>;

export function validateSystemPromptRequest(value: unknown): SystemPromptRequest {
  if (Value.Check(requestSchema, value) && (value.scope !== "project" || value.sessionId))
    return value;
  throw new Error("Invalid system prompt request");
}

export function validateSystemPromptResult(value: unknown): SystemPromptResult {
  if (Value.Check(resultSchema, value) && (value.scope !== "project" || value.sessionId))
    return value;
  throw new Error("Invalid system prompt result");
}

export function validateEffectiveSystemPromptRequest(
  value: unknown,
): Static<typeof effectiveRequestSchema> {
  if (Value.Check(effectiveRequestSchema, value)) return value;
  throw new Error("Invalid effective system prompt request");
}

export function validateEffectiveSystemPrompt(value: unknown): EffectiveSystemPrompt {
  if (Value.Check(effectiveResultSchema, value)) return value;
  throw new Error("Invalid effective system prompt result");
}
