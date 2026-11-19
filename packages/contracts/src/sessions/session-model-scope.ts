import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const modelReference = Type.Object(
  { provider: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);
const requestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    models: Type.Union([Type.Null(), Type.Array(modelReference, { minItems: 1 })]),
    persist: Type.Boolean(),
  },
  { additionalProperties: false },
);

export type SessionModelScopeRequest = Static<typeof requestSchema>;

export function validateSessionModelScopeRequest(value: unknown): SessionModelScopeRequest {
  if (Value.Check(requestSchema, value)) return value;
  throw new Error("Invalid model scope");
}
