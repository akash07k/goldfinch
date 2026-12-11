import {
  questionFormFromToolArguments,
  validateQuestionFormResponse,
  type QuestionForm,
  type QuestionFormResponse,
} from "contracts";

export type QuestionHistoryData = {
  form: QuestionForm;
  response: QuestionFormResponse;
};

export function readQuestionHistory(
  name: string,
  args: unknown,
  result: string | undefined,
  outcome: string,
  toolCallId: string,
): QuestionHistoryData | undefined {
  if (name !== "ask_user" || outcome !== "success" || result === undefined) return;
  try {
    const form = questionFormFromToolArguments(args);
    const output: unknown = JSON.parse(result);
    if (
      !output ||
      typeof output !== "object" ||
      !("requestId" in output) ||
      typeof output.requestId !== "string" ||
      !output.requestId ||
      !("toolCallId" in output) ||
      typeof output.toolCallId !== "string" ||
      output.toolCallId !== toolCallId ||
      !("response" in output)
    )
      return;
    return { form, response: validateQuestionFormResponse(form, output.response) };
  } catch {
    return;
  }
}
