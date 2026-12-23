import { Type, type Static, type TSchema } from "typebox";
import { Value } from "./schema-value.js";
import { classifiedFeedbackSchema } from "./conversation/conversation-announcements.js";
import { firstSchemaError } from "./schema-error.js";

const text = Type.String({ minLength: 1 });
const options = { additionalProperties: false };

export const parentControlSchema = Type.Union([
  Type.Object(
    {
      type: Type.Literal("start"),
      dataRoot: text,
      runDirectory: text,
      runId: text,
      soundsDirectory: text,
      frontendDirectory: Type.Optional(text),
      appVersion: text,
    },
    options,
  ),
  Type.Object({ type: Type.Literal("prepare-quit") }, options),
  Type.Object({ type: Type.Literal("cancel-quit") }, options),
  Type.Object({ type: Type.Literal("enable-conversation-feedback") }, options),
  Type.Object(
    {
      type: Type.Literal("begin-session-deletion"),
      requestId: text,
      cwd: text,
      sessionFile: text,
      sessionId: text,
      token: Type.Optional(text),
    },
    options,
  ),
  Type.Object(
    {
      type: Type.Literal("finish-session-deletion"),
      requestId: text,
      token: text,
      deleted: Type.Optional(Type.Boolean()),
    },
    options,
  ),
  Type.Object({ type: Type.Literal("shutdown") }, options),
]);

export const backendControlSchema = Type.Union([
  Type.Object({ type: Type.Literal("owner-held") }, options),
  Type.Object({ type: Type.Literal("log-level"), debug: Type.Boolean() }, options),
  Type.Object(
    {
      type: Type.Literal("local-network-status"),
      active: Type.Boolean(),
      error: Type.Optional(text),
    },
    options,
  ),
  Type.Object({ type: Type.Literal("conversation-feedback-enabled") }, options),
  Type.Object(
    { type: Type.Literal("conversation-feedback"), feedback: classifiedFeedbackSchema },
    options,
  ),
  Type.Object(
    {
      type: Type.Literal("conversation-session-name"),
      sessionId: text,
      name: Type.Optional(text),
    },
    options,
  ),
  Type.Object(
    {
      type: Type.Literal("quit-state"),
      pendingDeletionShutdown: Type.Optional(Type.Boolean()),
      connectedFrontends: Type.Optional(Type.Integer({ minimum: 0, maximum: 4294967295 })),
      sessions: Type.Array(
        Type.Object(
          {
            sessionId: text,
            cwd: text,
            name: Type.Optional(text),
            queued: Type.Optional(Type.Boolean()),
          },
          options,
        ),
      ),
      omitted: Type.Optional(
        Type.Object(
          {
            sessions: Type.Integer({ minimum: 1, maximum: 4294967295 }),
            queued: Type.Integer({ minimum: 0, maximum: 4294967295 }),
          },
          options,
        ),
      ),
      drafts: Type.Union([
        Type.Object(
          {
            status: Type.Literal("ready"),
            atRisk: Type.Integer({ minimum: 0, maximum: 4294967295 }),
          },
          options,
        ),
        Type.Object({ status: Type.Literal("error"), message: text }, options),
      ]),
    },
    options,
  ),
  Type.Object({ type: Type.Literal("quit-canceled") }, options),
  Type.Object(
    {
      type: Type.Literal("session-deletion-begun"),
      requestId: text,
      result: Type.Union([
        Type.Object({ status: Type.Literal("ready"), token: text }, options),
        Type.Object({ status: Type.Literal("error"), message: text }, options),
      ]),
    },
    options,
  ),
  Type.Object(
    {
      type: Type.Literal("session-deletion-finished"),
      requestId: text,
      result: Type.Union([
        Type.Object({ status: Type.Literal("finished") }, options),
        Type.Object({ status: Type.Literal("error"), message: text }, options),
      ]),
    },
    options,
  ),
  Type.Object(
    {
      type: Type.Literal("ready"),
      protocolVersion: Type.Literal(1),
      endpoint: Type.String({ pattern: "^http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}$" }),
    },
    options,
  ),
  Type.Object(
    {
      type: Type.Literal("startup-failure"),
      kind: Type.Union([
        Type.Literal("invalid-settings"),
        Type.Literal("settings-io"),
        Type.Literal("logging"),
        Type.Literal("listener"),
        Type.Literal("control"),
      ]),
      message: text,
      path: Type.Optional(text),
    },
    options,
  ),
  Type.Object({ type: Type.Literal("backend-failure"), message: text }, options),
]);

export type ParentControl = Static<typeof parentControlSchema>;
export type BackendControl = Static<typeof backendControlSchema>;

function validate<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (Value.Check(schema, value)) return value;
  const error = firstSchemaError(schema, value);
  throw new Error(`${error?.path || "/"}: ${error?.message || "Invalid control message"}`);
}

export function validateParentControl(value: unknown): ParentControl {
  return validate(parentControlSchema, value);
}

export function validateBackendControl(value: unknown): BackendControl {
  const message = validate(backendControlSchema, value);
  if (
    message.type === "ready" &&
    Number(message.endpoint.slice(message.endpoint.lastIndexOf(":") + 1)) > 65535
  ) {
    throw new Error("Invalid control endpoint port");
  }
  if (
    message.type === "quit-state" &&
    message.omitted &&
    message.omitted.queued > message.omitted.sessions
  ) {
    throw new Error("Invalid omitted Quit session counts");
  }
  return message;
}
