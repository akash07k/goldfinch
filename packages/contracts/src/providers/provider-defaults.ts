import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const strict = { additionalProperties: false };
const text = Type.String({ minLength: 1 });
const nullableText = Type.Union([Type.String(), Type.Null()]);
const project = Type.Union([
  Type.Object({ kind: Type.Literal("selected"), sessionId: text }, strict),
  Type.Object({ kind: Type.Literal("folder"), cwd: text }, strict),
]);
export const providerDefaultsTargetSchema = Type.Union([
  Type.Object({ scope: Type.Literal("global"), project: Type.Optional(project) }, strict),
  Type.Object({ scope: Type.Literal("project"), project }, strict),
]);
export const providerDefaultsRevisionsSchema = Type.Object(
  { global: text, project: Type.Union([text, Type.Null()]) },
  strict,
);
const pair = Type.Object({ provider: text, model: text }, strict);
const requestSchema = Type.Union([
  Type.Object({ action: Type.Literal("load"), target: providerDefaultsTargetSchema }, strict),
  Type.Object(
    {
      action: Type.Literal("save"),
      target: providerDefaultsTargetSchema,
      revisions: providerDefaultsRevisionsSchema,
      projectTrust: Type.Union([Type.Boolean(), Type.Null()]),
      pair: Type.Union([pair, Type.Null()]),
      scopeChoice: Type.Union([Type.Literal("ask"), Type.Literal("keep"), Type.Literal("include")]),
    },
    strict,
  ),
]);
const source = Type.Union([Type.Literal("global"), Type.Literal("project"), Type.Literal("none")]);
const slot = <T extends TSchema>(value: T) =>
  Type.Object({ value, source, invalid: Type.Boolean() }, strict);
const textSlot = slot(nullableText);
const patternsSlot = slot(Type.Union([Type.Array(Type.String()), Type.Null()]));
const resolvedPair = Type.Object({ provider: textSlot, model: textSlot }, strict);
const assessment = Type.Union([
  Type.Literal("unrestricted"),
  Type.Literal("included"),
  Type.Literal("excluded"),
  Type.Literal("unavailable"),
  Type.Literal("invalid"),
  Type.Literal("unknown"),
]);
const stateSchema = Type.Object(
  {
    target: providerDefaultsTargetSchema,
    globalPath: text,
    projectPath: Type.Union([text, Type.Null()]),
    projectCwd: Type.Union([text, Type.Null()]),
    projectTrust: Type.Union([Type.Boolean(), Type.Null()]),
    automaticTrustPolicy: Type.Union([Type.Literal("always"), Type.Literal("never"), Type.Null()]),
    modelContext: Type.Union([
      Type.Literal("setup"),
      Type.Literal("trusted-conversation"),
      Type.Literal("untrusted-conversation"),
    ]),
    revisions: providerDefaultsRevisionsSchema,
    global: resolvedPair,
    project: Type.Union([resolvedPair, Type.Null()]),
    effective: Type.Union([resolvedPair, Type.Null()]),
    enabledModels: Type.Union([patternsSlot, Type.Null()]),
    effectiveIfTrusted: Type.Union([resolvedPair, Type.Null()]),
    scopeIfTrusted: Type.Union([patternsSlot, Type.Null()]),
    effectiveScope: assessment,
    effectiveScopeIfTrusted: Type.Optional(assessment),
    effectiveScopeIfUntrusted: Type.Optional(assessment),
    models: Type.Array(
      Type.Object(
        { provider: text, id: text, name: Type.String(), available: Type.Boolean() },
        strict,
      ),
    ),
  },
  strict,
);
const saveResultSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("saved"),
      Type.Literal("scope-confirmation-required"),
      Type.Literal("scope-unavailable"),
    ]),
  },
  strict,
);

export type ProviderDefaultsRequest = Static<typeof requestSchema>;
export type ProviderDefaultsState = Static<typeof stateSchema>;
export type ProviderDefaultsSaveResult = Static<typeof saveResultSchema>;

export function validateProviderDefaultsRequest(value: unknown): ProviderDefaultsRequest {
  if (Value.Check(requestSchema, value)) return value;
  throw new Error("Invalid provider defaults request");
}

export function validateProviderDefaultsState(value: unknown): ProviderDefaultsState {
  if (Value.Check(stateSchema, value)) return value;
  throw new Error("Invalid provider defaults state");
}

export function validateProviderDefaultsSaveResult(value: unknown): ProviderDefaultsSaveResult {
  if (Value.Check(saveResultSchema, value)) return value;
  throw new Error("Invalid provider defaults save result");
}
