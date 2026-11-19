import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const requestSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), trusted: Type.Boolean() },
  { additionalProperties: false },
);

const trustSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
    activeTrusted: Type.Boolean(),
    saved: Type.Union([
      Type.Null(),
      Type.Object(
        { path: Type.String({ minLength: 1 }), trusted: Type.Boolean() },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);

export function validateSessionTrustRequest(value: unknown): Static<typeof requestSchema> {
  if (Value.Check(requestSchema, value)) return value;
  throw new Error("Invalid session trust request");
}

export function validateSessionTrust(value: unknown): Static<typeof trustSchema> {
  if (Value.Check(trustSchema, value)) return value;
  throw new Error("Invalid session trust");
}
