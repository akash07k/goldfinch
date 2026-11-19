import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { providerDefaultsTargetSchema } from "../providers/provider-defaults.js";

const strict = { additionalProperties: false };
const text = Type.String({ minLength: 1 });
const action = Type.Union([
  Type.Literal("install"),
  Type.Literal("remove"),
  Type.Literal("update"),
]);
const item = Type.Object(
  {
    source: text,
    scope: Type.Union([Type.Literal("user"), Type.Literal("project")]),
    filtered: Type.Boolean(),
    installedPath: Type.Optional(text),
  },
  strict,
);
const request = Type.Union([
  Type.Object({ action: Type.Literal("inspect"), target: providerDefaultsTargetSchema }, strict),
  Type.Object(
    {
      action: Type.Union([Type.Literal("install"), Type.Literal("remove")]),
      target: providerDefaultsTargetSchema,
      revision: text,
      source: text,
    },
    strict,
  ),
  Type.Object(
    { action: Type.Literal("update"), target: providerDefaultsTargetSchema, revision: text },
    strict,
  ),
]);
const inspection = Type.Object(
  {
    target: providerDefaultsTargetSchema,
    projectTrusted: Type.Union([Type.Boolean(), Type.Null()]),
    revision: text,
    offline: Type.Boolean(),
    packages: Type.Array(item),
  },
  strict,
);
const operation = Type.Object(
  {
    id: text,
    action,
    status: Type.Union([
      Type.Literal("running"),
      Type.Literal("complete"),
      Type.Literal("failed"),
      Type.Literal("uncertain"),
    ]),
    message: Type.String(),
    progress: Type.Array(Type.String()),
  },
  strict,
);

export type PackageManagerRequest = Static<typeof request>;
export type PackageInspection = Static<typeof inspection>;
export type PackageOperation = Static<typeof operation>;

export function validatePackageManagerRequest(value: unknown): PackageManagerRequest {
  if (Value.Check(request, value)) return value;
  throw new Error("Invalid Pi package request.");
}

export function validatePackageInspection(value: unknown): PackageInspection {
  if (Value.Check(inspection, value)) return value;
  throw new Error("Invalid Pi package inspection.");
}

export function validatePackageOperation(value: unknown): PackageOperation {
  if (Value.Check(operation, value)) return value;
  throw new Error("Invalid Pi package operation.");
}
