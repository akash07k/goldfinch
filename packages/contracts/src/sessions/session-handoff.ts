import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { thinkingLevelSchema } from "../conversation/conversation.js";

const model = {
  provider: Type.String({ minLength: 1 }),
  id: Type.String({ minLength: 1 }),
};

export const handoffRequestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    writer: Type.Union([
      Type.Object({ kind: Type.Literal("live") }, { additionalProperties: false }),
      Type.Object({ kind: Type.Literal("fresh"), ...model }, { additionalProperties: false }),
    ]),
    instructions: Type.String(),
  },
  { additionalProperties: false },
);

export const handoffResultSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    prompt: Type.String({ minLength: 1 }),
    truncated: Type.Boolean(),
    sourceSelection: Type.Object(
      { ...model, thinkingLevel: thinkingLevelSchema },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const handoffDestinationSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    continuation: Type.Object(
      { ...model, thinkingLevel: thinkingLevelSchema },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export type HandoffRequest = Static<typeof handoffRequestSchema>;
export type HandoffResult = Static<typeof handoffResultSchema>;
export type HandoffDestination = Static<typeof handoffDestinationSchema>;

export function validateHandoffRequest(value: unknown): HandoffRequest {
  if (Value.Check(handoffRequestSchema, value)) return value;
  throw new Error("Invalid handoff request");
}

export function validateHandoffResult(value: unknown): HandoffResult {
  if (Value.Check(handoffResultSchema, value)) return value;
  throw new Error("Invalid handoff result");
}

export function validateHandoffDestination(value: unknown): HandoffDestination {
  if (Value.Check(handoffDestinationSchema, value)) return value;
  throw new Error("Invalid handoff destination");
}
