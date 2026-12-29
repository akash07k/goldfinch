import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";
import { firstSchemaError } from "../schema-error.js";
import { validateQuestionForm, type QuestionFormField } from "./question-form.js";

const optionSchema = Type.Object(
  {
    value: Type.String(),
    label: Type.String(),
    description: Type.Optional(Type.String()),
    recommended: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

const fieldSchema = Type.Object(
  {
    key: Type.String(),
    kind: Type.Union([
      Type.Literal("text"),
      Type.Literal("single"),
      Type.Literal("multi"),
      Type.Literal("boolean"),
      Type.Literal("number"),
      Type.Literal("integer"),
    ]),
    title: Type.Optional(Type.String()),
    description: Type.Optional(Type.String()),
    context: Type.Optional(Type.String()),
    options: Type.Optional(Type.Array(optionSchema)),
    defaultValue: Type.Optional(Type.Union([Type.String(), Type.Boolean(), Type.Number()])),
    defaultValues: Type.Optional(Type.Array(Type.String())),
    allowComment: Type.Optional(Type.Boolean()),
    required: Type.Optional(Type.Boolean()),
    strict: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const questionToolSchema = Type.Object(
  {
    message: Type.String(),
    context: Type.Optional(Type.String()),
    fields: Type.Array(fieldSchema),
  },
  { additionalProperties: false },
);

export type QuestionToolArguments = Static<typeof questionToolSchema>;
type Field = QuestionToolArguments["fields"][number];

const optionalFieldKeys = new Set([
  "title",
  "description",
  "context",
  "options",
  "defaultValue",
  "defaultValues",
  "allowComment",
  "required",
  "strict",
]);
const optionalOptionKeys = new Set(["description", "recommended"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function omitOptionalNulls(value: unknown, optionalKeys: Set<string>): unknown {
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key, item]) => item !== null || !optionalKeys.has(key)),
  );
}

export function prepareQuestionToolArguments(value: unknown): QuestionToolArguments {
  const form = omitOptionalNulls(value, new Set(["context"]));
  const prepared =
    isObject(form) && Array.isArray(form.fields)
      ? {
          ...form,
          fields: form.fields.map((raw) => {
            const field = omitOptionalNulls(raw, optionalFieldKeys);
            return isObject(field) && Array.isArray(field.options)
              ? {
                  ...field,
                  options: field.options.map((option) =>
                    omitOptionalNulls(option, optionalOptionKeys),
                  ),
                }
              : field;
          }),
        }
      : form;
  if (!Value.Check(questionToolSchema, prepared)) {
    const error = firstSchemaError(questionToolSchema, prepared);
    throw new Error(
      error
        ? `Invalid question tool arguments. ${error.path || "/"}: ${error.message}`
        : "Invalid question tool arguments.",
    );
  }
  return prepared;
}

function fieldFromDescriptor(field: Field): QuestionFormField {
  const choice = field.kind === "single" || field.kind === "multi";
  if (choice !== (field.options !== undefined))
    throw new Error("Question options must be provided only for choice fields.");
  if (field.defaultValues !== undefined && field.kind !== "multi")
    throw new Error("Multiple defaults require a multiple-choice field.");
  if (field.defaultValue !== undefined) {
    const expected =
      field.kind === "text" || field.kind === "single"
        ? "string"
        : field.kind === "integer"
          ? "number"
          : field.kind;
    if (
      typeof field.defaultValue !== expected ||
      (typeof field.defaultValue === "number" && !Number.isFinite(field.defaultValue)) ||
      (field.kind === "integer" && !Number.isInteger(field.defaultValue))
    )
      throw new Error("Question default does not match the field type.");
  }
  const metadata = {
    ...(field.title !== undefined && { title: field.title }),
    ...(field.description !== undefined && { description: field.description }),
    ...(field.context !== undefined && { context: field.context }),
    ...(field.allowComment !== undefined && { allowComment: field.allowComment }),
    ...(field.required !== undefined || field.strict !== undefined
      ? {
          validation: {
            ...(field.required !== undefined && { required: field.required }),
            ...(field.strict !== undefined && { strict: field.strict }),
          },
        }
      : {}),
  };
  if (choice) {
    const options = field.options!;
    const labels = options.map(({ value, label }) => ({ const: value, title: label }));
    const optionMetadata = options.map(({ value, description, recommended }) => ({
      value,
      ...(description !== undefined && { description }),
      ...(recommended !== undefined && { recommended }),
    }));
    if (field.kind === "multi") {
      if (field.defaultValue !== undefined) throw new Error("Invalid multiple-choice default.");
      return {
        ...metadata,
        type: "array",
        items: { type: "string", anyOf: labels },
        optionMetadata,
        ...(field.defaultValues !== undefined && { default: field.defaultValues }),
      };
    }
    return {
      ...metadata,
      type: "string",
      oneOf: labels,
      optionMetadata,
      ...(typeof field.defaultValue === "string" && { default: field.defaultValue }),
    };
  }
  switch (field.kind) {
    case "text":
      return {
        ...metadata,
        type: "string",
        ...(typeof field.defaultValue === "string" && { default: field.defaultValue }),
      };
    case "boolean":
      return {
        ...metadata,
        type: "boolean",
        ...(typeof field.defaultValue === "boolean" && { default: field.defaultValue }),
      };
    case "number":
    case "integer":
      return {
        ...metadata,
        type: field.kind,
        ...(typeof field.defaultValue === "number" && { default: field.defaultValue }),
      };
    default:
      throw new Error("Invalid question field kind.");
  }
}

export function questionFormFromToolArguments(value: unknown) {
  const args = prepareQuestionToolArguments(value);
  const fieldOrder = args.fields.map((field) => field.key);
  if (new Set(fieldOrder).size !== fieldOrder.length)
    throw new Error("Question field keys must be distinct.");
  const properties = Object.fromEntries(
    args.fields.map((field) => [field.key, fieldFromDescriptor(field)]),
  );
  return validateQuestionForm({
    message: args.message,
    ...(args.context !== undefined && { context: args.context }),
    requestedSchema: { fieldOrder, properties },
  });
}
