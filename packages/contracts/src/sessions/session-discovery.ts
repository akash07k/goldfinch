import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";

const sessionSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    path: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
    name: Type.Optional(Type.String()),
    parentSessionPath: Type.Optional(Type.String({ minLength: 1 })),
    modified: Type.String({ minLength: 1 }),
    messageCount: Type.Number({ minimum: 0 }),
    firstMessage: Type.String(),
  },
  { additionalProperties: false },
);

const directorySchema = Type.Object(
  {
    cwd: Type.String({ minLength: 1 }),
    kind: Type.Optional(Type.Literal("chat")),
    sessions: Type.Array(sessionSchema),
    today: Type.Array(Type.String()),
    yesterday: Type.Array(Type.String()),
    last7Days: Type.Array(Type.String()),
    last15Days: Type.Array(Type.String()),
    last30Days: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

const snapshotSchema = Type.Object(
  {
    type: Type.Literal("session-discovery"),
    directories: Type.Array(directorySchema),
    errors: Type.Array(
      Type.Object(
        {
          path: Type.String(),
          kind: Type.Union([
            Type.Literal("storage-root"),
            Type.Literal("invalid-session"),
            Type.Literal("working-directory"),
            Type.Literal("external-change"),
          ]),
          message: Type.String(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const sessionDiscoverySchema = Type.Union([
  snapshotSchema,
  Type.Object(
    {
      type: Type.Literal("session-discovery-error"),
      message: Type.String(),
    },
    { additionalProperties: false },
  ),
]);

export type SessionDiscovery = Static<typeof sessionDiscoverySchema>;

const renameSessionSchema = Type.Object(
  {
    cwd: Type.String({ minLength: 1 }),
    sessionFile: Type.String({ minLength: 1 }),
    name: Type.String(),
  },
  { additionalProperties: false },
);

export type RenameSession = Static<typeof renameSessionSchema>;

export function validateRenameSession(value: unknown): RenameSession {
  if (Value.Check(renameSessionSchema, value)) return value;
  throw new Error("Invalid session rename");
}

const sessionDeletionActionSchema = Type.Union([
  Type.Object(
    {
      action: Type.Literal("prepare"),
      cwd: Type.String({ minLength: 1 }),
      sessionFile: Type.String({ minLength: 1 }),
      sessionId: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([
        Type.Literal("status"),
        Type.Literal("dismiss"),
        Type.Literal("retry-cleanup"),
      ]),
      token: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("delete-permanently"),
      cwd: Type.String({ minLength: 1 }),
      sessionFile: Type.String({ minLength: 1 }),
      sessionId: Type.String({ minLength: 1 }),
      token: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal("discard-unsaved"),
      cwd: Type.String({ minLength: 1 }),
      sessionFile: Type.String({ minLength: 1 }),
      sessionId: Type.String({ minLength: 1 }),
      token: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  ),
]);

const sessionDeletionPreparationSchema = Type.Object(
  { token: Type.String({ minLength: 1 }), unsaved: Type.Boolean() },
  { additionalProperties: false },
);

const sessionDeletionStatusSchema = Type.Union([
  Type.Object(
    {
      status: Type.Union([
        Type.Literal("pending"),
        Type.Literal("ready"),
        Type.Literal("executing"),
        Type.Literal("cleaning"),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      status: Type.Union([Type.Literal("failed"), Type.Literal("cleanup-failed")]),
      message: Type.String({ minLength: 1 }),
    },
    { additionalProperties: false },
  ),
]);

export type SessionDeletionAction = Static<typeof sessionDeletionActionSchema>;
export type SessionDeletionTarget = Omit<
  Extract<SessionDeletionAction, { action: "prepare" }>,
  "action"
>;

export function validateSessionDeletionAction(value: unknown) {
  if (Value.Check(sessionDeletionActionSchema, value)) return value;
  throw new Error("Invalid session deletion");
}

export function validateSessionDeletionPreparation(value: unknown) {
  if (Value.Check(sessionDeletionPreparationSchema, value)) return value;
  throw new Error("Invalid session deletion preparation");
}

export function validateSessionDeletionStatus(value: unknown) {
  if (Value.Check(sessionDeletionStatusSchema, value)) return value;
  throw new Error("Invalid session deletion status");
}

export function validateSessionDiscovery(value: unknown): SessionDiscovery {
  if (Value.Check(sessionDiscoverySchema, value)) return value;
  throw new Error("Invalid session discovery state");
}
