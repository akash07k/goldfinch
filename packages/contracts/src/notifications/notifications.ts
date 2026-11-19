import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const strict = { additionalProperties: false };
const notificationFields = {
  source: Type.Union([Type.Literal("backend"), Type.Literal("frontend")]),
  kind: Type.Union([
    Type.Literal("success"),
    Type.Literal("info"),
    Type.Literal("warning"),
    Type.Literal("error"),
    Type.Literal("completion"),
    Type.Literal("input"),
  ]),
  message: Type.String({ minLength: 1 }),
  sessionId: Type.Optional(Type.String({ minLength: 1 })),
};
const draftSchema = Type.Object(notificationFields, strict);
const notificationSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    createdAt: Type.String({ minLength: 1 }),
    ...notificationFields,
  },
  strict,
);
const historySchema = Type.Object(
  { entries: Type.Array(notificationSchema, { maxItems: 200 }) },
  strict,
);
const pendingSchema = Type.Array(
  Type.Object(
    {
      id: Type.String({ minLength: 1 }),
      sessionId: Type.String({ minLength: 1 }),
      cwd: Type.String({ minLength: 1 }),
      sessionFile: Type.Optional(Type.String({ minLength: 1 })),
      title: Type.String(),
      method: Type.Union([
        Type.Literal("select"),
        Type.Literal("confirm"),
        Type.Literal("input"),
        Type.Literal("editor"),
        Type.Literal("project-trust"),
        Type.Literal("question"),
      ]),
    },
    strict,
  ),
);

export type NotificationDraft = Static<typeof draftSchema>;
export type Notification = Static<typeof notificationSchema>;
export type NotificationHistory = Static<typeof historySchema>;
export type PendingNotification = Static<typeof pendingSchema>[number];

export function validateNotificationDraft(value: unknown): NotificationDraft {
  if (Value.Check(draftSchema, value)) return value;
  throw new Error("Invalid notification");
}

export function validateNotificationHistory(value: unknown): NotificationHistory {
  if (Value.Check(historySchema, value)) return value;
  throw new Error("Invalid notification history");
}

export function validatePendingNotifications(value: unknown): PendingNotification[] {
  if (Value.Check(pendingSchema, value)) return value;
  throw new Error("Invalid pending notifications");
}
