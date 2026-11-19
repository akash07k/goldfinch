import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const sessionPathsRequestSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), prefix: Type.String() },
  { additionalProperties: false },
);
export const sessionPathsSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    items: Type.Array(
      Type.Object(
        { path: Type.String(), directory: Type.Boolean() },
        { additionalProperties: false },
      ),
    ),
    warnings: Type.Array(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);
export type SessionPathsRequest = Static<typeof sessionPathsRequestSchema>;
export type SessionPaths = Static<typeof sessionPathsSchema>;

export function validateSessionPathsRequest(value: unknown): SessionPathsRequest {
  if (Value.Check(sessionPathsRequestSchema, value)) return value;
  throw new Error("Invalid path suggestion request");
}

export function validateSessionPaths(value: unknown): SessionPaths {
  if (Value.Check(sessionPathsSchema, value)) return value;
  throw new Error("Invalid path suggestions");
}
