import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";

const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1 });
const method = Type.Union([Type.Literal("api_key"), Type.Literal("oauth")]);
const inputPrompt = <const PromptType extends string>(type: PromptType) =>
  Type.Object(
    {
      type: Type.Literal(type),
      id,
      message: Type.String(),
      placeholder: Type.Optional(Type.String()),
      required: Type.Optional(Type.Boolean()),
    },
    strict,
  );
const prompt = Type.Union([
  inputPrompt("text"),
  inputPrompt("secret"),
  inputPrompt("manual_code"),
  Type.Object(
    {
      type: Type.Literal("select"),
      id,
      message: Type.String(),
      options: Type.Array(
        Type.Object(
          { id, label: Type.String(), description: Type.Optional(Type.String()) },
          strict,
        ),
      ),
    },
    strict,
  ),
]);
const notice = Type.Union([
  Type.Object(
    {
      type: Type.Literal("info"),
      message: Type.String(),
      links: Type.Optional(
        Type.Array(
          Type.Object({ url: Type.String(), label: Type.Optional(Type.String()) }, strict),
        ),
      ),
    },
    strict,
  ),
  Type.Object(
    {
      type: Type.Literal("auth_url"),
      url: Type.String(),
      instructions: Type.Optional(Type.String()),
    },
    strict,
  ),
  Type.Object(
    {
      type: Type.Literal("device_code"),
      userCode: Type.String(),
      verificationUri: Type.String(),
      openBrowserOnConfirm: Type.Optional(Type.Boolean()),
      copyCodeOnConfirm: Type.Optional(Type.Boolean()),
      intervalSeconds: Type.Optional(Type.Number()),
      expiresInSeconds: Type.Optional(Type.Number()),
    },
    strict,
  ),
  Type.Object({ type: Type.Literal("progress"), message: Type.String() }, strict),
]);

export const providerSetupStateSchema = Type.Object(
  {
    providers: Type.Array(
      Type.Object(
        {
          id,
          name: Type.String(),
          hasDefinition: Type.Optional(Type.Boolean()),
          hasStoredCredential: Type.Optional(Type.Boolean()),
          unregistered: Type.Optional(Type.Boolean()),
          status: Type.Object(
            {
              configured: Type.Boolean(),
              source: Type.Optional(Type.String()),
              label: Type.Optional(Type.String()),
            },
            strict,
          ),
          methods: Type.Array(Type.Object({ type: method, name: Type.String() }, strict)),
        },
        strict,
      ),
    ),
    configurationError: Type.Optional(Type.String()),
    flow: Type.Union([
      Type.Null(),
      Type.Object(
        {
          id,
          provider: id,
          operation: Type.Union([method, Type.Literal("logout")]),
          status: Type.Union([
            Type.Literal("working"),
            Type.Literal("complete"),
            Type.Literal("failed"),
            Type.Literal("canceled"),
          ]),
          prompt: Type.Optional(prompt),
          notices: Type.Array(notice),
          message: Type.Optional(Type.String()),
        },
        strict,
      ),
    ]),
  },
  strict,
);

export const providerSetupActionSchema = Type.Union([
  Type.Object(
    { type: Type.Literal("refresh"), waitForCompletion: Type.Optional(Type.Boolean()) },
    strict,
  ),
  Type.Object({ type: Type.Literal("refresh-llama") }, strict),
  Type.Object({ type: Type.Literal("login"), provider: id, method }, strict),
  Type.Object({ type: Type.Literal("logout"), provider: id }, strict),
  Type.Object({ type: Type.Literal("acknowledge"), id }, strict),
  Type.Object(
    { type: Type.Literal("cancel"), id, waitForCompletion: Type.Optional(Type.Boolean()) },
    strict,
  ),
  Type.Object({ type: Type.Literal("respond"), id, promptId: id, value: Type.String() }, strict),
]);

export type ProviderSetupState = Static<typeof providerSetupStateSchema>;
export type ProviderSetupAction = Static<typeof providerSetupActionSchema>;

export function validateProviderSetupState(value: unknown): ProviderSetupState {
  if (Value.Check(providerSetupStateSchema, value)) return value;
  throw new Error("Invalid provider setup state");
}

export function validateProviderSetupAction(value: unknown): ProviderSetupAction {
  if (Value.Check(providerSetupActionSchema, value)) return value;
  throw new Error("Invalid provider setup action");
}
