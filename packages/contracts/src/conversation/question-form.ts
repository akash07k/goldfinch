import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";

const fieldMetadata = {
  title: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  context: Type.Optional(Type.String()),
  allowComment: Type.Optional(Type.Boolean()),
  validation: Type.Optional(
    Type.Object(
      { required: Type.Optional(Type.Boolean()), strict: Type.Optional(Type.Boolean()) },
      { additionalProperties: false },
    ),
  ),
};

const optionMetadata = Type.Optional(
  Type.Array(
    Type.Object(
      {
        value: Type.String(),
        description: Type.Optional(Type.String()),
        recommended: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
  ),
);
const labeledOption = Type.Object(
  { const: Type.String(), title: Type.String() },
  { additionalProperties: false },
);
const objectOptions = { additionalProperties: false };

export const questionFormFieldSchema = Type.Union([
  Type.Object(
    { ...fieldMetadata, type: Type.Literal("string"), default: Type.Optional(Type.String()) },
    objectOptions,
  ),
  Type.Object(
    {
      ...fieldMetadata,
      type: Type.Literal("string"),
      enum: Type.Array(Type.String()),
      enumNames: Type.Optional(Type.Array(Type.String())),
      optionMetadata,
      default: Type.Optional(Type.String()),
    },
    objectOptions,
  ),
  Type.Object(
    {
      ...fieldMetadata,
      type: Type.Literal("string"),
      oneOf: Type.Array(labeledOption),
      optionMetadata,
      default: Type.Optional(Type.String()),
    },
    objectOptions,
  ),
  Type.Object(
    {
      ...fieldMetadata,
      type: Type.Literal("array"),
      items: Type.Object(
        { type: Type.Literal("string"), enum: Type.Array(Type.String()) },
        objectOptions,
      ),
      optionMetadata,
      default: Type.Optional(Type.Array(Type.String())),
    },
    objectOptions,
  ),
  Type.Object(
    {
      ...fieldMetadata,
      type: Type.Literal("array"),
      items: Type.Object(
        { type: Type.Literal("string"), anyOf: Type.Array(labeledOption) },
        objectOptions,
      ),
      optionMetadata,
      default: Type.Optional(Type.Array(Type.String())),
    },
    objectOptions,
  ),
  Type.Object(
    { ...fieldMetadata, type: Type.Literal("boolean"), default: Type.Optional(Type.Boolean()) },
    objectOptions,
  ),
  Type.Object(
    { ...fieldMetadata, type: Type.Literal("number"), default: Type.Optional(Type.Number()) },
    objectOptions,
  ),
  Type.Object(
    { ...fieldMetadata, type: Type.Literal("integer"), default: Type.Optional(Type.Integer()) },
    objectOptions,
  ),
]);

export const questionFormSchema = Type.Object(
  {
    message: Type.String(),
    context: Type.Optional(Type.String()),
    requestedSchema: Type.Object(
      {
        fieldOrder: Type.Array(Type.String()),
        properties: Type.Record(
          Type.String({ pattern: "^[\\s\\S]*$" }),
          questionFormFieldSchema,
          objectOptions,
        ),
      },
      objectOptions,
    ),
  },
  objectOptions,
);

const comment = { comment: Type.Optional(Type.String()) };
export const questionFormAnswerSchema = Type.Union([
  Type.Object({ kind: Type.Literal("skipped") }, objectOptions),
  Type.Object({ kind: Type.Literal("selected"), value: Type.String(), ...comment }, objectOptions),
  Type.Object({ kind: Type.Literal("custom"), text: Type.String(), ...comment }, objectOptions),
  Type.Object(
    {
      kind: Type.Literal("value"),
      value: Type.Union([Type.String(), Type.Boolean(), Type.Number()]),
      ...comment,
    },
    objectOptions,
  ),
  Type.Object(
    {
      kind: Type.Literal("multi"),
      values: Type.Array(Type.String()),
      custom: Type.Optional(Type.String()),
      ...comment,
    },
    objectOptions,
  ),
]);

const outcomeOnly = <const Outcome extends string>(outcome: Outcome) =>
  Type.Object({ outcome: Type.Literal(outcome) }, objectOptions);

export const questionFormResponseSchema = Type.Union([
  Type.Object(
    {
      outcome: Type.Literal("answered"),
      answers: Type.Record(
        Type.String({ pattern: "^[\\s\\S]*$" }),
        questionFormAnswerSchema,
        objectOptions,
      ),
    },
    objectOptions,
  ),
  outcomeOnly("declined"),
  outcomeOnly("cancelled"),
  outcomeOnly("interrupted"),
]);

export const questionFormRequestSchema = Type.Object(
  {
    method: Type.Literal("question-form"),
    id: Type.String({ minLength: 1 }),
    sessionId: Type.String({ minLength: 1 }),
    toolCallId: Type.String({ minLength: 1 }),
    form: questionFormSchema,
  },
  objectOptions,
);

export const questionFormSubmissionSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    id: Type.String({ minLength: 1 }),
    submissionId: Type.String({ minLength: 1 }),
    response: questionFormResponseSchema,
  },
  objectOptions,
);

export const questionFormSubmissionResultSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("accepted"),
      Type.Literal("settled"),
      Type.Literal("interrupted"),
      Type.Literal("unknown"),
    ]),
  },
  objectOptions,
);

export type QuestionFormField = Static<typeof questionFormFieldSchema>;
export type QuestionForm = Static<typeof questionFormSchema>;
export type QuestionFormAnswer = Static<typeof questionFormAnswerSchema>;
export type QuestionFormResponse = Static<typeof questionFormResponseSchema>;
export type QuestionFormRequest = Static<typeof questionFormRequestSchema>;
export type QuestionFormSubmission = Static<typeof questionFormSubmissionSchema>;
export type QuestionFormSubmissionResult = Static<typeof questionFormSubmissionResultSchema>;

export function questionFormEntries(form: QuestionForm): Array<[string, QuestionFormField]> {
  return form.requestedSchema.fieldOrder.map((key) => [key, form.requestedSchema.properties[key]!]);
}

export function questionFormOptions(field: QuestionFormField) {
  const choices =
    "enum" in field
      ? field.enum.map((value, index) => ({ value, label: field.enumNames?.[index] ?? value }))
      : "oneOf" in field
        ? field.oneOf.map((option) => ({ value: option.const, label: option.title }))
        : field.type === "array"
          ? "enum" in field.items
            ? field.items.enum.map((value) => ({ value, label: value }))
            : field.items.anyOf.map((option) => ({ value: option.const, label: option.title }))
          : undefined;
  if (!choices) return undefined;
  const metadata = "optionMetadata" in field ? field.optionMetadata : undefined;
  return choices.map((choice) => {
    const option = metadata?.find((item) => item.value === choice.value);
    return {
      ...choice,
      ...(option?.description !== undefined ? { description: option.description } : {}),
      ...(option?.recommended !== undefined ? { recommended: option.recommended } : {}),
    };
  });
}

export function validateQuestionForm(value: unknown): QuestionForm {
  if (!Value.Check(questionFormSchema, value)) throw new Error("Invalid question form.");
  const { fieldOrder, properties } = value.requestedSchema;
  if (
    fieldOrder.length !== Object.keys(properties).length ||
    new Set(fieldOrder).size !== fieldOrder.length ||
    fieldOrder.some((key) => !Object.hasOwn(properties, key))
  )
    throw new Error("Question field order must match the field keys.");
  for (const field of Object.values(value.requestedSchema.properties)) {
    const options = questionFormOptions(field)?.map((option) => option.value);
    if (options && new Set(options).size !== options.length)
      throw new Error("Question options must have distinct values.");
    if ("enumNames" in field && field.enumNames && field.enumNames.length !== field.enum.length)
      throw new Error("Question option labels must match the option values.");
    if ("optionMetadata" in field && field.optionMetadata) {
      const metadataValues = field.optionMetadata.map((entry) => entry.value);
      if (
        new Set(metadataValues).size !== metadataValues.length ||
        metadataValues.some((entry) => !options?.includes(entry))
      )
        throw new Error("Question option metadata must match distinct option values.");
    }
  }
  return value;
}

export function validateQuestionFormRequest(value: unknown): QuestionFormRequest {
  if (!Value.Check(questionFormRequestSchema, value))
    throw new Error("Invalid question form request.");
  validateQuestionForm(value.form);
  return value;
}

export function validateQuestionFormSubmission(value: unknown): QuestionFormSubmission {
  if (!Value.Check(questionFormSubmissionSchema, value))
    throw new Error("Invalid question form submission.");
  return value;
}

export function validateQuestionFormSubmissionResult(value: unknown): QuestionFormSubmissionResult {
  if (!Value.Check(questionFormSubmissionResultSchema, value))
    throw new Error("Invalid question form submission result.");
  return value;
}

export function validateQuestionFormResponse(
  form: QuestionForm,
  value: unknown,
): QuestionFormResponse {
  if (!Value.Check(questionFormResponseSchema, value))
    throw new Error("Invalid question response.");
  if (value.outcome !== "answered") return value;
  const fields = form.requestedSchema.properties;
  const keys = Object.keys(fields);
  if (
    Object.keys(value.answers).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value.answers, key))
  )
    throw new Error("Question response fields do not match the request.");
  for (const key of keys) {
    const field = fields[key]!;
    const answer = value.answers[key]!;
    const options = questionFormOptions(field)?.map((option) => option.value);
    const strict = field.validation?.strict === true;
    if ("comment" in answer && answer.comment !== undefined && !field.allowComment)
      throw new Error("Comments are not allowed for this field.");
    if (answer.kind === "skipped") {
      if (field.validation?.required)
        throw new Error("This field is required. Enter or choose an answer.");
    } else if (answer.kind === "selected") {
      if (field.type !== "string" || !options?.includes(answer.value))
        throw new Error("Invalid selected option.");
    } else if (answer.kind === "multi") {
      if (
        field.type !== "array" ||
        new Set(answer.values).size !== answer.values.length ||
        answer.values.some(
          (selected) =>
            !options?.includes(selected) && (strict || !field.default?.includes(selected)),
        ) ||
        (strict && answer.custom !== undefined)
      )
        throw new Error("Invalid multiple-choice answer.");
    } else if (answer.kind === "custom") {
      if (field.type === "array" || (field.type === "string" && !options) || strict)
        throw new Error("Invalid custom answer.");
    } else if (
      options ||
      typeof answer.value !== (field.type === "integer" ? "number" : field.type) ||
      (field.type === "integer" && !Number.isInteger(answer.value)) ||
      (typeof answer.value === "number" && !Number.isFinite(answer.value))
    ) {
      throw new Error(
        field.type === "integer"
          ? "Enter a whole number."
          : "Enter an answer of the type this field asks for.",
      );
    }
  }
  return value;
}
