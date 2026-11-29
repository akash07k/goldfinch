import type { InputRequest, QuestionResponse } from "contracts";

export type QuestionDraft = Array<
  QuestionResponse["answers"][number] & { customSelected: boolean }
>;

export function emptyQuestionDraft(
  request: Extract<InputRequest, { method: "question" }>,
): QuestionDraft {
  return request.questions.map(() => ({
    selected: [],
    custom: "",
    comment: "",
    skipped: false,
    customSelected: false,
  }));
}
