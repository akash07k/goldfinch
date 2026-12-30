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

export const backendRuntimeInfoSchema = Type.Object(
  {
    os: Type.String({ minLength: 1 }),
    arch: Type.String({ minLength: 1 }),
    bunVersion: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const foundationStateEventSchema = Type.Object(
  {
    type: Type.Literal("foundation-state"),
    appVersion: Type.String({ minLength: 1 }),
    pathStyle: Type.Optional(Type.Union([Type.Literal("windows"), Type.Literal("posix")])),
    runtime: Type.Optional(backendRuntimeInfoSchema),
    settings: settingsSchema,
  },
  { additionalProperties: false },
);

export type FoundationStateEvent = Static<typeof foundationStateEventSchema>;

const identityString = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[A-Za-z0-9._+:-]+$",
});
const optionalIdentity = Type.Union([identityString, Type.Null()]);

export const desktopRuntimeInfoSchema = Type.Object(
  {
    appVersion: identityString,
    build: Type.Union([Type.Literal("debug"), Type.Literal("release")]),
    gitRevision: optionalIdentity,
    os: identityString,
    arch: identityString,
    bunVersion: optionalIdentity,
    piVersion: optionalIdentity,
    packageInfoError: Type.Boolean(),
    localLogsAvailable: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type DesktopRuntimeInfo = Static<typeof desktopRuntimeInfoSchema>;

export type RuntimeDiagnosticsReport = {
  formatVersion: 1;
  generatedAt: string;
  frontend: "Desktop WebView" | "Local web" | "Remote web";
  connection: "connected" | "connecting" | "reconnecting" | "unavailable";
  connectionMode: "Local" | "Remote";
  desktop: DesktopRuntimeInfo | null;
  backend: {
    appVersion: string | null;
    os: string | null;
    arch: string | null;
    bunVersion: string | null;
  };
  webview: { version: string | null };
  mute: {
    soundMuted: boolean;
    soundSource: "runtime" | "persisted";
    progressSpeechMuted: boolean;
    progressSpeechSource: "runtime" | "persisted";
  };
};

function boundedIdentity(value: string | undefined): string | null {
  return value && Value.Check(identityString, value) ? value : null;
}

export function validateDesktopRuntimeInfo(value: unknown): DesktopRuntimeInfo {
  if (Value.Check(desktopRuntimeInfoSchema, value)) return value;
  throw new Error("Invalid desktop runtime information");
}

export function createRuntimeDiagnosticsReport(
  state: FoundationStateEvent | undefined,
  connection: "connected" | "connecting" | "reconnecting",
  options: {
    desktop: DesktopRuntimeInfo | null;
    desktopShell: boolean;
    remote: boolean;
    mute: RuntimeDiagnosticsReport["mute"];
    userAgent: string;
  },
): RuntimeDiagnosticsReport {
  const browserVersion =
    /Edg\/([\d.]+)/.exec(options.userAgent)?.[1] ??
    /Chrome\/([\d.]+)/.exec(options.userAgent)?.[1] ??
    /Firefox\/([\d.]+)/.exec(options.userAgent)?.[1];
  return {
    formatVersion: 1,
    generatedAt: new Date().toISOString(),
    frontend: options.desktopShell
      ? "Desktop WebView"
      : options.remote
        ? "Remote web"
        : "Local web",
    connection: state ? connection : "unavailable",
    connectionMode: options.remote ? "Remote" : "Local",
    desktop: options.desktop,
    backend: {
      appVersion: boundedIdentity(state?.appVersion),
      os: boundedIdentity(state?.runtime?.os),
      arch: boundedIdentity(state?.runtime?.arch),
      bunVersion: boundedIdentity(state?.runtime?.bunVersion),
    },
    webview: { version: boundedIdentity(browserVersion) },
    mute: options.mute,
  };
}

export function formatRuntimeDiagnostics(report: RuntimeDiagnosticsReport): string {
  return [
    "Goldfinch runtime diagnostics",
    `Format: ${report.formatVersion}`,
    `Generated: ${report.generatedAt}`,
    `Frontend: ${report.frontend}`,
    `Connection: ${report.connection} (${report.connectionMode})`,
    "",
    "Desktop",
    `Version: ${report.desktop?.appVersion ?? "Unavailable"}`,
    `Build: ${report.desktop?.build ?? "Unavailable"}`,
    `Git revision: ${report.desktop?.gitRevision ?? "Unavailable"}`,
    `OS: ${report.desktop?.os ?? "Unavailable"}`,
    `Architecture: ${report.desktop?.arch ?? "Unavailable"}`,
    `Bundled Bun: ${report.desktop?.bunVersion ?? "Unavailable"}`,
    `Bundled Pi: ${report.desktop?.piVersion ?? "Unavailable"}`,
    "",
    "Backend",
    `Version: ${report.backend.appVersion ?? "Unavailable"}`,
    `OS: ${report.backend.os ?? "Unavailable"}`,
    `Architecture: ${report.backend.arch ?? "Unavailable"}`,
    `Bun: ${report.backend.bunVersion ?? "Unavailable"}`,
    "",
    "Browser runtime",
    `Version: ${report.webview.version ?? "Unavailable"}`,
    "",
    "Ambient feedback",
    `Sounds: ${report.mute.soundMuted ? "muted" : "unmuted"} (${report.mute.soundSource})`,
    `Progress speech: ${report.mute.progressSpeechMuted ? "muted" : "unmuted"} (${report.mute.progressSpeechSource})`,
  ].join("\n");
}

export const debugActionSchema = Type.Object(
  { debug: Type.Boolean(), fullPayload: Type.Optional(Type.Boolean()) },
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
