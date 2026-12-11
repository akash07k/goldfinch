import {
  questionFormOptions,
  questionFormEntries,
  validateQuestionFormResponse,
  type QuestionForm,
  type QuestionFormAnswer,
  type QuestionFormField,
} from "contracts";

export type QuestionFormDraft = Record<
  string,
  {
    answer?: QuestionFormAnswer;
    comment?: string;
    customText?: string;
    numericText?: string;
  }
>;

function initialAnswer(field: QuestionFormField): QuestionFormAnswer | undefined {
  if (!("default" in field) || field.default === undefined) return undefined;
  if (field.type === "array") return { kind: "multi", values: [...field.default] };
  if (field.type === "string") {
    const options = questionFormOptions(field);
    if (options) {
      return options.some((option) => option.value === field.default)
        ? { kind: "selected", value: field.default }
        : { kind: "custom", text: field.default };
    }
  }
  return { kind: "value", value: field.default };
}

export function createQuestionFormDraft(form: QuestionForm): QuestionFormDraft {
  return Object.fromEntries(
    questionFormEntries(form).map(([key, field]) => {
      const answer = initialAnswer(field);
      return [key, answer ? { answer } : {}];
    }),
  );
}

export function prepareQuestionFormResponse(form: QuestionForm, draft: QuestionFormDraft) {
  const answers: Array<[string, QuestionFormAnswer]> = [];
  const errors: Array<[string, string]> = [];
  const skipped: string[] = [];
  for (const [key, field] of questionFormEntries(form)) {
    const entry = draft[key];
    if (!entry || !Object.hasOwn(draft, key)) throw new Error("Question draft is incomplete.");
    if (entry.numericText !== undefined && entry.answer?.kind !== "value") {
      errors.push([key, "Enter a number or choose another answer."]);
      continue;
    }
    const answer = entry.answer ?? { kind: "skipped" };
    if (answer.kind === "skipped" && entry.comment) {
      errors.push([key, "Remove the comment or provide an answer."]);
      continue;
    }
    const value =
      answer.kind !== "skipped" && entry.comment !== undefined
        ? { ...answer, comment: entry.comment }
        : answer;
    try {
      validateQuestionFormResponse(
        {
          message: form.message,
          requestedSchema: { fieldOrder: [key], properties: { [key]: field } },
        },
        { outcome: "answered", answers: { [key]: value } },
      );
      answers.push([key, value]);
      if (value.kind === "skipped") skipped.push(key);
    } catch (error) {
      errors.push([key, error instanceof Error ? error.message : "Invalid answer."]);
    }
  }
  if (errors.length) return { status: "invalid" as const, errors: Object.fromEntries(errors) };
  return {
    status: "ready" as const,
    response: { outcome: "answered" as const, answers: Object.fromEntries(answers) },
    skipped,
  };
}
