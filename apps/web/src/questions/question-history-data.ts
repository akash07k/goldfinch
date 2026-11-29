import { validateInputRequest, validateInputResponse, type QuestionResponse } from "contracts";

type Request = Extract<ReturnType<typeof validateInputRequest>, { method: "question" }>;
export type QuestionHistoryData = {
  request: Request;
  answers?: QuestionResponse["answers"];
};

export function readQuestionHistory(
  name: string,
  args: unknown,
  result: string | undefined,
  outcome: string,
): QuestionHistoryData | undefined {
  if (name !== "ask_user" || outcome !== "success" || result === undefined) return;
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  try {
    const parameters = args as Record<string, unknown>;
    const canceled = result === "The question was canceled or interrupted.";
    const output: unknown = canceled ? undefined : JSON.parse(result);
    if (!canceled && (!output || typeof output !== "object" || Array.isArray(output))) return;
    const data = output as Record<string, unknown> | undefined;
    if (!canceled && data?.status !== "answered") return;
    const request = validateInputRequest({
      id: "history",
      sessionId: "history",
      method: "question",
      title: parameters.title,
      questions: canceled ? parameters.questions : data?.questions,
    });
    if (request.method !== "question") return;
    if (canceled) return { request };
    const response = validateInputResponse({
      id: "history",
      sessionId: "history",
      value: { answers: data?.answers },
    });
    if (!response.value || typeof response.value !== "object") return;
    if (response.value.answers.length !== request.questions.length) return;
    return { request, answers: response.value.answers };
  } catch {
    return;
  }
}
