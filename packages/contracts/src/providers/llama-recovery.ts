import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";

const strict = { additionalProperties: false };
const modelStatus = Type.Union([
  Type.Literal("unloaded"),
  Type.Literal("loading"),
  Type.Literal("loaded"),
  Type.Literal("sleeping"),
  Type.Literal("downloading"),
  Type.Literal("unknown"),
]);

const llamaRecoveryStateSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("idle"),
      Type.Literal("listing"),
      Type.Literal("loading"),
      Type.Literal("unloading"),
      Type.Literal("refreshing"),
      Type.Literal("searching"),
      Type.Literal("inspecting"),
      Type.Literal("downloading"),
      Type.Literal("canceling"),
      Type.Literal("restoring"),
      Type.Literal("ready"),
      Type.Literal("complete"),
      Type.Literal("failed"),
      Type.Literal("uncertain"),
    ]),
    models: Type.Array(
      Type.Object({ id: Type.String({ minLength: 1 }), status: modelStatus }, strict),
    ),
    router: Type.Optional(Type.String()),
    modelId: Type.Optional(Type.String()),
    message: Type.Optional(Type.String()),
    operationId: Type.Optional(Type.String({ minLength: 1 })),
    progress: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    restoreModels: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    restoreResults: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: Type.String({ minLength: 1 }),
            status: Type.Union([
              Type.Literal("restored"),
              Type.Literal("already-loaded"),
              Type.Literal("failed"),
              Type.Literal("uncertain"),
              Type.Literal("not-attempted"),
            ]),
          },
          strict,
        ),
      ),
    ),
    searchResults: Type.Optional(
      Type.Array(
        Type.Object({ id: Type.String({ minLength: 1 }), downloads: Type.Number() }, strict),
      ),
    ),
    details: Type.Optional(
      Type.Object(
        {
          id: Type.String({ minLength: 1 }),
          gated: Type.Union([Type.Literal(false), Type.Literal("auto"), Type.Literal("manual")]),
          quantizations: Type.Array(
            Type.Object(
              { name: Type.String({ minLength: 1 }), size: Type.Optional(Type.Number()) },
              strict,
            ),
          ),
        },
        strict,
      ),
    ),
  },
  strict,
);

const llamaRecoveryActionSchema = Type.Union([
  Type.Object({ type: Type.Literal("list") }, strict),
  Type.Object({ type: Type.Literal("refresh") }, strict),
  Type.Object(
    {
      type: Type.Literal("load"),
      modelId: Type.String({ minLength: 1 }),
      mode: Type.Optional(Type.Union([Type.Literal("keep"), Type.Literal("replace")])),
      loadedModels: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    },
    strict,
  ),
  Type.Object({ type: Type.Literal("unload"), modelId: Type.String({ minLength: 1 }) }, strict),
  Type.Object(
    { type: Type.Literal("search"), query: Type.String({ minLength: 1, maxLength: 200 }) },
    strict,
  ),
  Type.Object({ type: Type.Literal("details"), modelId: Type.String({ minLength: 1 }) }, strict),
  Type.Object(
    {
      type: Type.Literal("download"),
      modelId: Type.String({ minLength: 1 }),
      quantization: Type.Optional(Type.String({ minLength: 1 })),
    },
    strict,
  ),
  Type.Object({ type: Type.Literal("cancel"), operationId: Type.String({ minLength: 1 }) }, strict),
  Type.Object(
    { type: Type.Literal("restore"), modelIds: Type.Array(Type.String({ minLength: 1 })) },
    strict,
  ),
  Type.Object(
    { type: Type.Literal("dismiss-restore"), modelIds: Type.Array(Type.String({ minLength: 1 })) },
    strict,
  ),
]);

export type LlamaRecoveryState = Static<typeof llamaRecoveryStateSchema>;
export type LlamaRecoveryAction = Static<typeof llamaRecoveryActionSchema>;

export function validateLlamaRecoveryState(value: unknown): LlamaRecoveryState {
  if (Value.Check(llamaRecoveryStateSchema, value)) return value;
  throw new Error("Invalid llama.cpp recovery state");
}

export function validateLlamaRecoveryAction(value: unknown): LlamaRecoveryAction {
  if (Value.Check(llamaRecoveryActionSchema, value)) return value;
  throw new Error("Invalid llama.cpp recovery action");
}
