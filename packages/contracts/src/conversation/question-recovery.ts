import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  questionFormResponseSchema,
  questionFormSchema,
  validateQuestionForm,
  validateQuestionFormResponse,
} from "./question-form.js";

export const questionRecoveryRecordSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    requestId: Type.String({ minLength: 1 }),
    toolCallId: Type.String({ minLength: 1 }),
    submissionId: Type.String({ minLength: 1 }),
    form: questionFormSchema,
    response: questionFormResponseSchema,
    provenance: Type.Union([
      Type.Object({ kind: Type.Literal("user") }, { additionalProperties: false }),
      Type.Object(
        { kind: Type.Literal("agent"), sessionId: Type.String({ minLength: 1 }) },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);

export type QuestionRecoveryRecord = Static<typeof questionRecoveryRecordSchema>;

export const questionRecoveryListSchema = Type.Object(
  {
    records: Type.Array(questionRecoveryRecordSchema),
    unreadable: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export const questionRecoveryDismissResultSchema = Type.Object(
  { status: Type.Union([Type.Literal("removed"), Type.Literal("unknown")]) },
  { additionalProperties: false },
);

export function validateQuestionRecoveryRecord(value: unknown): QuestionRecoveryRecord {
  if (!Value.Check(questionRecoveryRecordSchema, value))
    throw new Error("Invalid question recovery record.");
  const form = validateQuestionForm(value.form);
  const response = validateQuestionFormResponse(form, value.response);
  if (response.outcome === "interrupted")
    throw new Error("An interrupted question is not an accepted answer.");
  return value;
}

export function validateQuestionRecoveryList(value: unknown) {
  if (!Value.Check(questionRecoveryListSchema, value))
    throw new Error("Invalid question recovery list.");
  for (const record of value.records) validateQuestionRecoveryRecord(record);
  return value;
}

export function validateQuestionRecoveryDismissResult(value: unknown) {
  if (!Value.Check(questionRecoveryDismissResultSchema, value))
    throw new Error("Invalid question recovery dismissal.");
  return value;
}
