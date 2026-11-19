import { Type, type Static } from "@sinclair/typebox";

const questionOptionSchema = Type.Object(
  {
    label: Type.String({ minLength: 1 }),
    description: Type.Optional(Type.String()),
    recommended: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

const questionFields = {
  question: Type.String({ minLength: 1 }),
  context: Type.Optional(Type.String()),
};

const choiceFields = {
  ...questionFields,
  options: Type.Array(questionOptionSchema, { minItems: 1 }),
};

export const questionSchema = Type.Union([
  Type.Object({ ...questionFields, kind: Type.Literal("text") }, { additionalProperties: false }),
  Type.Object({ ...choiceFields, kind: Type.Literal("single") }, { additionalProperties: false }),
  Type.Object({ ...choiceFields, kind: Type.Literal("multiple") }, { additionalProperties: false }),
]);

export const questionToolParameters = Type.Object(
  {
    title: Type.String({ minLength: 1 }),
    questions: Type.Array(questionSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
);

export const questionAnswerSchema = Type.Object(
  {
    selected: Type.Array(Type.String()),
    custom: Type.String(),
    comment: Type.String(),
    skipped: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const questionResponseSchema = Type.Object(
  { answers: Type.Array(questionAnswerSchema, { minItems: 1 }) },
  { additionalProperties: false },
);

export type Question = Static<typeof questionSchema>;
export type QuestionResponse = Static<typeof questionResponseSchema>;
