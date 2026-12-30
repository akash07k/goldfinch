import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";
import { sessionVisitSchema } from "../conversation/conversation.js";
import { firstSchemaError } from "../schema-error.js";

export const composerSendKeySchema = Type.Union([
  Type.Literal("enter"),
  Type.Literal("ctrl-enter"),
]);
export type ComposerSendKey = Static<typeof composerSendKeySchema>;
export const composerBusySendSchema = Type.Union([Type.Literal("steer"), Type.Literal("followUp")]);
export type ComposerBusySend = Static<typeof composerBusySendSchema>;
export const questionPresentationSchema = Type.Union([
  Type.Literal("modal"),
  Type.Literal("inline"),
]);
export type QuestionPresentation = Static<typeof questionPresentationSchema>;
export const composerEditLatestKeySchema = Type.Union([
  Type.Literal("alt-up"),
  Type.Literal("ctrl-up"),
]);
export type ComposerEditLatestKey = Static<typeof composerEditLatestKeySchema>;

export const readingSettingsSchema = Type.Partial(
  Type.Object({
    previewMode: Type.Union([Type.Literal("words"), Type.Literal("full")]),
    previewTime: Type.Union([Type.Literal("relative"), Type.Literal("clock")]),
    previewClockWithRelative: Type.Boolean(),
    previewClockExcludeRecent: Type.Boolean(),
    previewClockRecentHours: Type.Number({ exclusiveMinimum: 0 }),
    previewWordLimit: Type.Integer({ minimum: 1 }),
    announceWordCount: Type.Boolean(),
    transcriptLoadSize: Type.Integer({ minimum: 1 }),
    respectPiReasoningVisibility: Type.Boolean(),
    headingLevels: Type.Union([Type.Literal("nested"), Type.Literal("authored")]),
    doublePressIntervalMs: Type.Number({ exclusiveMinimum: 0 }),
  }),
  { additionalProperties: false },
);
export type ReadingSettings = Static<typeof readingSettingsSchema>;

const eventFeedbackSchema = Type.Partial(
  Type.Object({ speech: Type.Boolean(), sound: Type.Boolean() }),
  { additionalProperties: false },
);
const feedbackEventsSchema = Type.Partial(
  Type.Object({
    submission: eventFeedbackSchema,
    thinking: eventFeedbackSchema,
    tools: eventFeedbackSchema,
    toolInterrupted: eventFeedbackSchema,
    queue: eventFeedbackSchema,
    completion: eventFeedbackSchema,
    error: eventFeedbackSchema,
    input: eventFeedbackSchema,
  }),
  { additionalProperties: false },
);
export const maxGenerationSoundPauseMs = 20_000;
export const feedbackSettingsSchema = Type.Partial(
  Type.Object({
    events: feedbackEventsSchema,
    periodicStatus: Type.Boolean(),
    periodicIntervalSeconds: Type.Number({ exclusiveMinimum: 0 }),
    workingMessageStyle: Type.Union([
      Type.Literal("mixed"),
      Type.Literal("finch"),
      Type.Literal("energetic"),
      Type.Literal("witty"),
      Type.Literal("calm"),
      Type.Literal("space"),
      Type.Literal("kitchen"),
      Type.Literal("detective"),
      Type.Literal("romantic"),
      Type.Literal("mischievous"),
      Type.Literal("plain"),
    ]),
    soundMuted: Type.Boolean(),
    progressSpeechMuted: Type.Boolean(),
    typingSound: Type.Boolean(),
    generationSoundPauseMs: Type.Integer({ minimum: 0, maximum: maxGenerationSoundPauseMs }),
    inputCountdown: Type.Boolean(),
    inputWarningSeconds: Type.Array(
      Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
      { uniqueItems: true },
    ),
    soundOrder: Type.Union([Type.Literal("sound-first"), Type.Literal("simultaneous")]),
    soundTheme: Type.String(),
  }),
  { additionalProperties: false },
);
export type FeedbackSettings = Static<typeof feedbackSettingsSchema>;
export type WorkingMessageStyle = NonNullable<FeedbackSettings["workingMessageStyle"]>;

const accessibilityActionSchema = Type.Union([
  Type.Object(
    { kind: Type.Literal("reading"), value: readingSettingsSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { kind: Type.Literal("feedback"), value: feedbackSettingsSchema },
    { additionalProperties: false },
  ),
]);
export type AccessibilityAction = Static<typeof accessibilityActionSchema>;

export function validateAccessibilityAction(value: unknown): AccessibilityAction {
  if (Value.Check(accessibilityActionSchema, value)) return value;
  throw new Error("Invalid accessibility preferences");
}

const soundThemesSchema = Type.Object(
  { themes: Type.Array(Type.String({ minLength: 1 })) },
  { additionalProperties: false },
);
export function validateSoundThemes(value: unknown): string[] {
  if (Value.Check(soundThemesSchema, value)) return value.themes;
  throw new Error("Invalid sound themes");
}

export const defaultReadingSettings = {
  previewMode: "words",
  previewTime: "relative",
  previewClockWithRelative: false,
  previewClockExcludeRecent: false,
  previewClockRecentHours: 1,
  previewWordLimit: 50,
  announceWordCount: true,
  transcriptLoadSize: 50,
  respectPiReasoningVisibility: false,
  headingLevels: "nested",
  doublePressIntervalMs: 500,
} as const;

const defaultEventFeedback = { speech: true, sound: true };
export const defaultFeedbackSettings = {
  events: {
    submission: defaultEventFeedback,
    thinking: defaultEventFeedback,
    tools: { speech: false, sound: true },
    toolInterrupted: defaultEventFeedback,
    queue: defaultEventFeedback,
    completion: defaultEventFeedback,
    error: defaultEventFeedback,
    input: defaultEventFeedback,
  },
  periodicStatus: true,
  periodicIntervalSeconds: 5,
  workingMessageStyle: "mixed",
  soundMuted: false,
  progressSpeechMuted: false,
  typingSound: true,
  generationSoundPauseMs: undefined as number | undefined,
  inputCountdown: true,
  inputWarningSeconds: [60, 10] as number[],
  soundOrder: "sound-first",
  soundTheme: "finch",
} as const;

export function resolveReadingSettings(settings?: ReadingSettings) {
  return { ...defaultReadingSettings, ...settings };
}

export function resolveFeedbackSettings(settings?: FeedbackSettings) {
  const defaults = defaultFeedbackSettings;
  return {
    ...defaults,
    ...settings,
    events: {
      submission: { ...defaults.events.submission, ...settings?.events?.submission },
      thinking: { ...defaults.events.thinking, ...settings?.events?.thinking },
      tools: { ...defaults.events.tools, ...settings?.events?.tools },
      toolInterrupted: { ...defaults.events.toolInterrupted, ...settings?.events?.toolInterrupted },
      queue: { ...defaults.events.queue, ...settings?.events?.queue },
      completion: { ...defaults.events.completion, ...settings?.events?.completion },
      error: { ...defaults.events.error, ...settings?.events?.error },
      input: { ...defaults.events.input, ...settings?.events?.input },
    },
  };
}

export const localNetworkSettingsSchema = Type.Object(
  { enabled: Type.Boolean(), port: Type.Integer({ minimum: 1, maximum: 65535 }) },
  { additionalProperties: false },
);
export type LocalNetworkSettings = Static<typeof localNetworkSettingsSchema>;
export const defaultLocalNetworkSettings: LocalNetworkSettings = { enabled: false, port: 4771 };

export function validateLocalNetworkSettings(value: unknown): LocalNetworkSettings {
  if (Value.Check(localNetworkSettingsSchema, value)) return value;
  throw new Error("Invalid Local network settings.");
}

const localNetworkStatusSchema = Type.Object(
  {
    preference: localNetworkSettingsSchema,
    active: Type.Boolean(),
    urls: Type.Array(Type.String({ minLength: 1 })),
    connected: Type.Integer({ minimum: 0 }),
    error: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);
export type LocalNetworkStatus = Static<typeof localNetworkStatusSchema>;

export function validateLocalNetworkStatus(value: unknown): LocalNetworkStatus {
  if (Value.Check(localNetworkStatusSchema, value)) return value;
  throw new Error("Invalid Local network status.");
}

export const piProfileSchema = Type.Union([
  Type.Object({ kind: Type.Literal("shared") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("managed") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("directory"), path: Type.String({ minLength: 1 }) },
    { additionalProperties: false },
  ),
]);
export type PiProfile = Static<typeof piProfileSchema>;

export function validatePiProfile(value: unknown): PiProfile {
  if (Value.Check(piProfileSchema, value)) return value;
  throw new Error("Invalid Pi profile.");
}

export function samePiProfile(left: PiProfile, right: PiProfile): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind !== "directory" || (right.kind === "directory" && left.path === right.path);
}

const piProfileStatusSchema = Type.Object(
  {
    choice: piProfileSchema,
    activeDirectory: Type.String({ minLength: 1 }),
    environmentOverride: Type.Boolean(),
    pendingRestart: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type PiProfileStatus = Static<typeof piProfileStatusSchema>;
export function validatePiProfileStatus(value: unknown): PiProfileStatus {
  if (Value.Check(piProfileStatusSchema, value)) return value;
  throw new Error("Invalid Pi profile status.");
}

export const settingsSchema = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    logging: Type.Object(
      { debug: Type.Boolean(), fullPayload: Type.Optional(Type.Boolean()) },
      { additionalProperties: false },
    ),
    sessionRoots: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    piProfile: Type.Optional(piProfileSchema),
    composer: Type.Optional(
      Type.Object(
        {
          sendKey: composerSendKeySchema,
          busySend: Type.Optional(composerBusySendSchema),
          questionPresentation: Type.Optional(questionPresentationSchema),
          questionContextExpanded: Type.Optional(Type.Boolean()),
          editLatestKey: Type.Optional(composerEditLatestKeySchema),
        },
        { additionalProperties: false },
      ),
    ),
    reading: Type.Optional(readingSettingsSchema),
    feedback: Type.Optional(feedbackSettingsSchema),
    localNetwork: Type.Optional(localNetworkSettingsSchema),
    providers: Type.Optional(
      Type.Object({ automaticCatalogRefresh: Type.Boolean() }, { additionalProperties: false }),
    ),
    navigation: Type.Optional(
      Type.Object(
        {
          pinnedDirectories: Type.Array(Type.String({ minLength: 1 })),
          pinnedSessions: Type.Array(sessionVisitSchema),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type Settings = Static<typeof settingsSchema>;
export type NavigationPreferences = NonNullable<Settings["navigation"]>;

export const defaultSettings: Settings = {
  schemaVersion: 1,
  logging: { debug: false, fullPayload: false },
};

export class SettingsValidationError extends Error {
  readonly reason: string;

  constructor(message: string, reason: string) {
    super(message);
    this.reason = reason;
  }
}

export function validateSettings(value: unknown): Settings {
  if (Value.Check(settingsSchema, value)) return value;
  const error = firstSchemaError(settingsSchema, value);
  const reason =
    error?.keyword === "boolean"
      ? "The settings file contains an unsupported key."
      : error?.path === "/schemaVersion"
        ? "The settings file has an unsupported version."
        : "The settings file contains an invalid value or a missing required setting.";
  throw new SettingsValidationError(
    `${error?.path || "/"}: ${error?.message || "Invalid settings"}`,
    reason,
  );
}
