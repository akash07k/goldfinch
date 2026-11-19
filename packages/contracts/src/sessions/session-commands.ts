import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

export const sessionCommandsSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    commands: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1 }),
          source: Type.Union([
            Type.Literal("builtin"),
            Type.Literal("extension"),
            Type.Literal("skill"),
            Type.Literal("prompt"),
          ]),
          description: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type SessionCommands = Static<typeof sessionCommandsSchema>;

export function validateSessionCommands(value: unknown): SessionCommands {
  if (Value.Check(sessionCommandsSchema, value)) return value;
  throw new Error("Invalid session commands");
}

const assistantTextSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), text: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export function validateAssistantText(value: unknown): Static<typeof assistantTextSchema> {
  if (Value.Check(assistantTextSchema, value)) return value;
  throw new Error("Invalid assistant text");
}

export function validateChangelog(value: unknown): Static<typeof assistantTextSchema> {
  if (Value.Check(assistantTextSchema, value)) return value;
  throw new Error("Invalid Pi release notes");
}

const sessionStatsSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    sessionFile: Type.Optional(Type.String()),
    userMessages: Type.Integer({ minimum: 0 }),
    assistantMessages: Type.Integer({ minimum: 0 }),
    toolCalls: Type.Integer({ minimum: 0 }),
    toolResults: Type.Integer({ minimum: 0 }),
    totalMessages: Type.Integer({ minimum: 0 }),
    tokens: Type.Object(
      {
        input: Type.Number({ minimum: 0 }),
        output: Type.Number({ minimum: 0 }),
        cacheRead: Type.Number({ minimum: 0 }),
        cacheWrite: Type.Number({ minimum: 0 }),
        total: Type.Number({ minimum: 0 }),
      },
      { additionalProperties: false },
    ),
    cost: Type.Number({ minimum: 0 }),
    usageBreakdown: Type.Array(
      Type.Object(
        {
          key: Type.String({ minLength: 1 }),
          tokens: Type.Number({ minimum: 0 }),
          cost: Type.Number({ minimum: 0 }),
          costKnown: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
    cacheRebilling: Type.Object(
      {
        missedTokens: Type.Number({ minimum: 0 }),
        missedCost: Type.Number({ minimum: 0 }),
        missCount: Type.Integer({ minimum: 0 }),
        costKnown: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    cacheWarming: Type.Object(
      {
        mode: Type.Union([Type.Literal("off"), Type.Literal("streaming"), Type.Literal("idle")]),
        state: Type.Union([
          Type.Literal("inactive"),
          Type.Literal("scheduled"),
          Type.Literal("refreshing"),
          Type.Literal("unavailable"),
        ]),
        reason: Type.Optional(Type.String()),
        nextWarmAt: Type.Optional(Type.Number({ minimum: 0 })),
        extensionOverride: Type.Optional(Type.Boolean()),
        action: Type.Optional(Type.String()),
        missCost: Type.Optional(Type.Number({ minimum: 0 })),
        warmCost: Type.Optional(Type.Number({ minimum: 0 })),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export function validateSessionStats(value: unknown): Static<typeof sessionStatsSchema> {
  if (Value.Check(sessionStatsSchema, value)) return value;
  throw new Error("Invalid session statistics");
}

const compactRequestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    instructions: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);

export function validateCompactRequest(value: unknown): Static<typeof compactRequestSchema> {
  if (Value.Check(compactRequestSchema, value)) return value;
  throw new Error("Invalid compaction request");
}

const exportRequestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    path: Type.String({ minLength: 1 }),
    format: Type.Union([Type.Literal("html"), Type.Literal("jsonl")]),
    overwrite: Type.Boolean(),
  },
  { additionalProperties: false },
);

export type ExportSessionRequest = Static<typeof exportRequestSchema>;

export function validateExportSessionRequest(value: unknown): ExportSessionRequest {
  if (Value.Check(exportRequestSchema, value)) return value;
  throw new Error("Invalid session export");
}

const exportResultSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), path: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export function validateExportSessionResult(value: unknown): Static<typeof exportResultSchema> {
  if (Value.Check(exportResultSchema, value)) return value;
  throw new Error("Invalid session export result");
}

const importResultSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
    sessionFile: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export function validateImportSessionRequest(value: unknown): Static<typeof exportResultSchema> {
  if (Value.Check(exportResultSchema, value)) return value;
  throw new Error("Invalid session import request");
}

export function validateImportSessionResult(value: unknown): Static<typeof importResultSchema> {
  if (Value.Check(importResultSchema, value)) return value;
  throw new Error("Invalid session import result");
}

export const commandArgumentsRequestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    command: Type.String({ minLength: 1 }),
    prefix: Type.String(),
  },
  { additionalProperties: false },
);

export const commandArgumentsSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    items: Type.Array(
      Type.Object(
        {
          value: Type.String(),
          label: Type.String(),
          description: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type CommandArgumentsRequest = Static<typeof commandArgumentsRequestSchema>;
export type CommandArguments = Static<typeof commandArgumentsSchema>;

export function validateCommandArgumentsRequest(value: unknown): CommandArgumentsRequest {
  if (Value.Check(commandArgumentsRequestSchema, value)) return value;
  throw new Error("Invalid command argument request");
}

export function validateCommandArguments(value: unknown): CommandArguments {
  if (Value.Check(commandArgumentsSchema, value)) return value;
  throw new Error("Invalid command argument suggestions");
}
