import { Type, type Static } from "typebox";
import { Value } from "./schema-value.js";
import { firstSchemaError } from "./schema-error.js";
import {
  composerBusySendSchema,
  composerEditLatestKeySchema,
  composerSendKeySchema,
  questionPresentationSchema,
  settingsSchema,
} from "./settings/settings.js";

export const foundationStateEventSchema = Type.Object(
  {
    type: Type.Literal("foundation-state"),
    appVersion: Type.String({ minLength: 1 }),
    pathStyle: Type.Optional(Type.Union([Type.Literal("windows"), Type.Literal("posix")])),
    settings: settingsSchema,
  },
  { additionalProperties: false },
);

export type FoundationStateEvent = Static<typeof foundationStateEventSchema>;

export const debugActionSchema = Type.Object(
  { debug: Type.Boolean() },
  { additionalProperties: false },
);

export const composerSendKeyActionSchema = Type.Object(
  {
    sendKey: composerSendKeySchema,
    busySend: Type.Optional(composerBusySendSchema),
    questionPresentation: Type.Optional(questionPresentationSchema),
    questionContextExpanded: Type.Optional(Type.Boolean()),
    editLatestKey: Type.Optional(composerEditLatestKeySchema),
  },
  { additionalProperties: false },
);

export const sessionRootsActionSchema = Type.Object(
  { roots: Type.Array(Type.String({ minLength: 1 })) },
  { additionalProperties: false },
);

export const navigationActionSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("directory"), cwd: Type.String({ minLength: 1 }), pinned: Type.Boolean() },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("session"),
      cwd: Type.String({ minLength: 1 }),
      sessionFile: Type.String({ minLength: 1 }),
      pinned: Type.Boolean(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal("move"),
      sessionFile: Type.String({ minLength: 1 }),
      direction: Type.Union([Type.Literal("up"), Type.Literal("down")]),
    },
    { additionalProperties: false },
  ),
]);
export type NavigationAction = Static<typeof navigationActionSchema>;

export const debugActionResultSchema = Type.Object(
  {
    settings: settingsSchema,
    nativeLogLevel: Type.Union([
      Type.Literal("sent"),
      Type.Literal("failed"),
      Type.Literal("unavailable"),
    ]),
  },
  { additionalProperties: false },
);

export type DebugActionResult = Static<typeof debugActionResultSchema>;

export function validateFoundationStateEvent(value: unknown): FoundationStateEvent {
  if (Value.Check(foundationStateEventSchema, value)) return value;
  const error = firstSchemaError(foundationStateEventSchema, value);
  throw new Error(`${error?.path || "/"}: ${error?.message || "Invalid foundation state"}`);
}

export function validateDebugAction(value: unknown): Static<typeof debugActionSchema> {
  if (Value.Check(debugActionSchema, value)) return value;
  throw new Error("Invalid debug preference");
}

export function validateComposerSendKeyAction(
  value: unknown,
): Static<typeof composerSendKeyActionSchema> {
  if (Value.Check(composerSendKeyActionSchema, value)) return value;
  throw new Error("Invalid composer send key preference");
}

export function validateSessionRootsAction(
  value: unknown,
): Static<typeof sessionRootsActionSchema> {
  if (Value.Check(sessionRootsActionSchema, value)) return value;
  throw new Error("Invalid session storage roots");
}

export function validateNavigationAction(value: unknown): NavigationAction {
  if (Value.Check(navigationActionSchema, value)) return value;
  throw new Error("Invalid navigation preference");
}

export function validateDebugActionResult(value: unknown): DebugActionResult {
  if (Value.Check(debugActionResultSchema, value)) return value;
  throw new Error("Invalid debug action result");
}
