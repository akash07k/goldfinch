import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";
import {
  providerDefaultsRevisionsSchema,
  providerDefaultsTargetSchema,
} from "../providers/provider-defaults.js";

type FieldDefinition = {
  id: string;
  group: string;
  label: string;
  kind: "boolean" | "integer" | "timeout" | "text" | "lines" | "choice";
  choices?: readonly string[];
  model?: boolean;
  globalOnly?: boolean;
  description?: string;
};

const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const batchingModes = ["one-at-a-time", "all"] as const;

export const piSettingsFields = [
  { id: "compaction.enabled", group: "Compaction", label: "Automatic compaction", kind: "boolean" },
  { id: "compaction.reserveTokens", group: "Compaction", label: "Reserve tokens", kind: "integer" },
  {
    id: "compaction.keepRecentTokens",
    group: "Compaction",
    label: "Recent tokens to keep",
    kind: "integer",
  },
  {
    id: "compaction.model.reserveTokens",
    group: "Compaction",
    label: "Model reserve tokens",
    kind: "integer",
    model: true,
  },
  {
    id: "compaction.model.keepRecentTokens",
    group: "Compaction",
    label: "Model recent tokens to keep",
    kind: "integer",
    model: true,
  },
  {
    id: "steeringMode",
    group: "Queues",
    label: "Steering batching",
    kind: "choice",
    choices: batchingModes,
  },
  {
    id: "followUpMode",
    group: "Queues",
    label: "Follow-up batching",
    kind: "choice",
    choices: batchingModes,
  },
  {
    id: "transport",
    group: "Connection",
    label: "Transport",
    kind: "choice",
    choices: ["auto", "sse", "websocket", "websocket-cached"],
  },
  {
    id: "cacheWarming",
    group: "Connection",
    label: "Cache warming",
    kind: "choice",
    choices: ["off", "streaming", "idle"],
    globalOnly: true,
    description:
      "Cache warming may make additional paid requests, including between runs in idle mode.",
  },
  { id: "images.autoResize", group: "Images", label: "Resize images", kind: "boolean" },
  { id: "images.blockImages", group: "Images", label: "Block images", kind: "boolean" },
  {
    id: "defaultThinkingLevel",
    group: "Thinking",
    label: "Default thinking level",
    kind: "choice",
    choices: thinkingLevels,
  },
  {
    id: "modelThinkingLevels",
    group: "Thinking",
    label: "Model thinking level",
    kind: "choice",
    choices: thinkingLevels,
    model: true,
  },
  {
    id: "thinkingBudgets.minimal",
    group: "Thinking",
    label: "Minimal thinking budget",
    kind: "integer",
  },
  { id: "thinkingBudgets.low", group: "Thinking", label: "Low thinking budget", kind: "integer" },
  {
    id: "thinkingBudgets.medium",
    group: "Thinking",
    label: "Medium thinking budget",
    kind: "integer",
  },
  { id: "thinkingBudgets.high", group: "Thinking", label: "High thinking budget", kind: "integer" },
  { id: "retry.enabled", group: "Retries", label: "Agent retries", kind: "boolean" },
  { id: "retry.maxRetries", group: "Retries", label: "Agent retry count", kind: "integer" },
  {
    id: "retry.baseDelayMs",
    group: "Retries",
    label: "Agent retry base delay (ms)",
    kind: "integer",
  },
  {
    id: "retry.maxAgentDelayMs",
    group: "Retries",
    label: "Agent retry maximum delay (ms)",
    kind: "integer",
  },
  {
    id: "retry.provider.timeoutMs",
    group: "Retries",
    label: "Provider request timeout (ms)",
    kind: "integer",
  },
  {
    id: "retry.provider.maxRetries",
    group: "Retries",
    label: "Provider retry count",
    kind: "integer",
    description: "Provider retries can delay Pi's handling of quota and usage-limit errors.",
  },
  {
    id: "retry.provider.maxRetryDelayMs",
    group: "Retries",
    label: "Provider maximum retry delay (ms)",
    kind: "integer",
    description: "Zero disables the delay limit.",
  },
  { id: "httpIdleTimeoutMs", group: "Retries", label: "HTTP idle timeout (ms)", kind: "timeout" },
  {
    id: "websocketConnectTimeoutMs",
    group: "Retries",
    label: "WebSocket connect timeout (ms)",
    kind: "timeout",
  },
  {
    id: "defaultTools",
    group: "Tools",
    label: "Default tools",
    kind: "lines",
    description:
      "One tool name per line. +name adds and -name removes a tool. An empty global list disables built-in defaults; an empty project list can inherit the global list.",
  },
  { id: "shellPath", group: "Tools", label: "Shell executable", kind: "text" },
  {
    id: "shellCommandPrefix",
    group: "Tools",
    label: "Shell command prefix",
    kind: "text",
    description: "Prepended to shell commands.",
  },
  {
    id: "codemode.mode",
    group: "Tools",
    label: "Codemode mode",
    kind: "choice",
    choices: ["on", "only"],
  },
  {
    id: "codemode.inlineBudget",
    group: "Tools",
    label: "Codemode inline token budget",
    kind: "integer",
  },
  {
    id: "branchSummary.reserveTokens",
    group: "History",
    label: "Branch summary reserve tokens",
    kind: "integer",
  },
  { id: "extensions", group: "Resources", label: "Extension paths", kind: "lines" },
  { id: "skills", group: "Resources", label: "Skill paths", kind: "lines" },
  { id: "prompts", group: "Resources", label: "Prompt template paths", kind: "lines" },
  {
    id: "enableSkillCommands",
    group: "Resources",
    label: "Enable skill commands",
    kind: "boolean",
  },
] as const satisfies readonly FieldDefinition[];

export type PiSettingsField = (typeof piSettingsFields)[number]["id"];
export type PiSettingsValue = boolean | number | string | string[];

const strict = { additionalProperties: false };
const text = Type.String({ minLength: 1 });
const value = Type.Union([
  Type.Boolean(),
  Type.Number(),
  Type.String(),
  Type.Array(Type.String()),
  Type.Null(),
]);
const requestSchema = Type.Union([
  Type.Object(
    {
      action: Type.Literal("load"),
      target: providerDefaultsTargetSchema,
      field: text,
      model: Type.Optional(text),
    },
    strict,
  ),
  Type.Object(
    {
      action: Type.Literal("save"),
      target: providerDefaultsTargetSchema,
      revisions: providerDefaultsRevisionsSchema,
      projectTrust: Type.Union([Type.Boolean(), Type.Null()]),
      field: text,
      model: Type.Optional(text),
      value,
    },
    strict,
  ),
]);
const slot = Type.Object({ present: Type.Boolean(), invalid: Type.Boolean(), value }, strict);
const stateSchema = Type.Object(
  {
    target: providerDefaultsTargetSchema,
    field: text,
    model: Type.Optional(text),
    globalPath: text,
    projectPath: Type.Union([text, Type.Null()]),
    projectCwd: Type.Union([text, Type.Null()]),
    projectTrust: Type.Union([Type.Boolean(), Type.Null()]),
    revisions: providerDefaultsRevisionsSchema,
    global: slot,
    project: Type.Union([slot, Type.Null()]),
    effective: Type.Union([
      Type.Object(
        {
          value,
          source: Type.Union([
            Type.Literal("global"),
            Type.Literal("project"),
            Type.Literal("built-in"),
            Type.Literal("combined"),
          ]),
          explanation: Type.Optional(Type.String()),
        },
        strict,
      ),
      Type.Null(),
    ]),
  },
  strict,
);
const saveResultSchema = Type.Object(
  {
    status: Type.Literal("saved"),
    application: Type.Union([
      Type.Literal("applied"),
      Type.Literal("reload"),
      Type.Literal("reopen"),
      Type.Literal("future"),
      Type.Literal("failed"),
    ]),
    message: Type.String(),
  },
  strict,
);
type CheckedRequest = Static<typeof requestSchema>;
export type PiSettingsRequest =
  | (Omit<Extract<CheckedRequest, { action: "load" }>, "field"> & { field: PiSettingsField })
  | (Omit<Extract<CheckedRequest, { action: "save" }>, "field"> & { field: PiSettingsField });
export type PiSettingsState = Omit<Static<typeof stateSchema>, "field"> & {
  field: PiSettingsField;
};
export type PiSettingsSaveResult = Static<typeof saveResultSchema>;

export function getPiSettingsField(id: string): FieldDefinition | undefined {
  return piSettingsFields.find((field) => field.id === id);
}

function isField(id: string): id is PiSettingsField {
  return piSettingsFields.some((field) => field.id === id);
}

export function piSettingsNumberRule(fieldId: PiSettingsField): "whole" | "nonnegative" | "any" {
  // Thinking budgets accept -1 for a model-chosen budget.
  if (fieldId.startsWith("thinkingBudgets.")) return "any";
  if (fieldId.startsWith("compaction.") || fieldId.endsWith(".maxRetries")) return "whole";
  return "nonnegative";
}

function isSettingNumber(fieldId: PiSettingsField, value: number): boolean {
  const rule = piSettingsNumberRule(fieldId);
  if (rule === "whole") return Number.isSafeInteger(value) && value >= 0;
  return Number.isFinite(value) && (rule === "any" || value >= 0);
}

export function isPiSettingsValue(
  fieldId: PiSettingsField,
  candidate: unknown,
): candidate is PiSettingsValue {
  const field = getPiSettingsField(fieldId);
  if (!field) return false;
  return Boolean(
    (field.kind === "boolean" && typeof candidate === "boolean") ||
    (field.kind === "integer" &&
      typeof candidate === "number" &&
      isSettingNumber(fieldId, candidate)) ||
    (field.kind === "timeout" &&
      typeof candidate === "number" &&
      Number.isFinite(candidate) &&
      candidate >= 0) ||
    (field.kind === "timeout" && candidate === "disabled") ||
    (field.kind === "text" && typeof candidate === "string") ||
    (field.kind === "lines" &&
      Array.isArray(candidate) &&
      candidate.every((entry) => typeof entry === "string")) ||
    (field.kind === "choice" &&
      typeof candidate === "string" &&
      field.choices?.includes(candidate)),
  );
}

export function validatePiSettingsRequest(input: unknown): PiSettingsRequest {
  if (!Value.Check(requestSchema, input)) throw new Error("Invalid Pi settings request");
  const field = getPiSettingsField(input.field);
  if (!field || !isField(input.field)) throw new Error("Unknown Pi setting");
  if (input.action === "save" && field.globalOnly && input.target.scope !== "global")
    throw new Error("This Pi setting is global only");
  if (field.model ? !input.model || !/^[^/]+\/.+$/u.test(input.model) : input.model !== undefined)
    throw new Error("Invalid model for Pi setting");
  if (input.action === "load") return { ...input, field: input.field };
  if (input.value !== null && !isPiSettingsValue(input.field, input.value))
    throw new Error("Invalid value for Pi setting");
  return { ...input, field: input.field };
}

export function validatePiSettingsState(input: unknown): PiSettingsState {
  if (!Value.Check(stateSchema, input) || !isField(input.field))
    throw new Error("Invalid Pi settings state");
  return { ...input, field: input.field };
}

export function validatePiSettingsSaveResult(input: unknown): PiSettingsSaveResult {
  if (!Value.Check(saveResultSchema, input)) throw new Error("Invalid Pi settings save result");
  return input;
}
