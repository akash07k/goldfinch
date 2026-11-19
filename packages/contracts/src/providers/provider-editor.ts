import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { json } from "../json.js";

const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1 });
const optionalText = Type.Union([Type.String(), Type.Null()]);
const optionalInteger = Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]);
const optionalBoolean = Type.Union([Type.Boolean(), Type.Null()]);
const providerFields = Type.Partial(
  Type.Object(
    {
      name: optionalText,
      baseUrl: optionalText,
      api: Type.Union([
        Type.Literal("openai-completions"),
        Type.Literal("openai-responses"),
        Type.Literal("anthropic-messages"),
        Type.Literal("google-generative-ai"),
        Type.Null(),
      ]),
      apiKey: optionalText,
      headers: Type.Union([Type.Record(Type.String(), Type.String()), Type.Null()]),
      authHeader: optionalBoolean,
    },
    strict,
  ),
);
const modelFields = Type.Partial(
  Type.Object(
    {
      name: optionalText,
      contextWindow: optionalInteger,
      maxTokens: optionalInteger,
      reasoning: optionalBoolean,
      input: Type.Union([
        Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), { minItems: 1 }),
        Type.Null(),
      ]),
    },
    strict,
  ),
);
const sampling = Type.Object(
  { set: Type.Record(Type.String({ minLength: 1 }), json), remove: Type.Array(id) },
  strict,
);
const common = { revision: id, provider: id };

export const providerEditorStateSchema = Type.Object(
  {
    revision: id,
    refreshError: Type.Optional(Type.String()),
    config: Type.Object(
      { providers: Type.Record(Type.String(), json) },
      { additionalProperties: json },
    ),
    models: Type.Array(
      Type.Object(
        {
          provider: Type.String(),
          id: Type.String(),
          name: Type.String(),
          api: Type.String(),
          contextWindow: Type.Number(),
          maxTokens: Type.Number(),
          reasoning: Type.Boolean(),
          input: Type.Array(Type.String()),
        },
        strict,
      ),
    ),
    registeredProviders: Type.Array(Type.String()),
  },
  strict,
);

export const providerDiscoveryRequestSchema = Type.Object(common, strict);
export const providerDiscoveryResultSchema = Type.Object(
  {
    models: Type.Array(Type.Object({ id, name: Type.String() }, strict)),
  },
  strict,
);

export const providerEditorActionSchema = Type.Union([
  Type.Object(
    {
      ...common,
      type: Type.Literal("save-provider"),
      create: Type.Boolean(),
      collisionConfirmed: Type.Boolean(),
      fields: providerFields,
    },
    strict,
  ),
  Type.Object(
    { ...common, type: Type.Literal("remove-provider"), removeCredential: Type.Boolean() },
    strict,
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal("save-model"),
      model: id,
      target: Type.Union([Type.Literal("custom"), Type.Literal("override")]),
      create: Type.Boolean(),
      collisionConfirmed: Type.Boolean(),
      fields: modelFields,
      sampling,
    },
    strict,
  ),
  Type.Object(
    {
      ...common,
      type: Type.Literal("remove-model"),
      model: id,
      target: Type.Union([Type.Literal("custom"), Type.Literal("override")]),
    },
    strict,
  ),
]);

export type ProviderEditorAction = Static<typeof providerEditorActionSchema>;
export type ProviderEditorState = Static<typeof providerEditorStateSchema>;
export type ProviderDiscoveryRequest = Static<typeof providerDiscoveryRequestSchema>;

export function validateProviderEditorAction(value: unknown): ProviderEditorAction {
  if (Value.Check(providerEditorActionSchema, value)) return value;
  throw new Error("Invalid provider editor action");
}

export function validateProviderEditorState(value: unknown): ProviderEditorState {
  if (Value.Check(providerEditorStateSchema, value)) return value;
  throw new Error("Invalid provider editor state");
}

export function validateProviderDiscoveryRequest(value: unknown): ProviderDiscoveryRequest {
  if (Value.Check(providerDiscoveryRequestSchema, value)) return value;
  throw new Error("Invalid provider discovery request");
}

export function validateProviderDiscoveryResult(
  value: unknown,
): Static<typeof providerDiscoveryResultSchema> {
  if (Value.Check(providerDiscoveryResultSchema, value)) return value;
  throw new Error("Invalid provider discovery result");
}
