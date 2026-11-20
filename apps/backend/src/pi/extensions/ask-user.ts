import { defineTool } from "@earendil-works/pi-coding-agent";
import { questionToolParameters, type Question, type QuestionResponse } from "contracts";
import type { createInputRequests } from "./input";

type QuestionResult =
  | { status: "canceled" }
  | { status: "answered"; questions: Question[]; answers: QuestionResponse["answers"] };

export function createAskUserTool(inputs: ReturnType<typeof createInputRequests>) {
  return defineTool<typeof questionToolParameters, QuestionResult>({
    name: "ask_user",
    label: "Ask user",
    description:
      'Ask the user one or more independent questions. Use kind "single" for one choice or a custom answer, "multiple" for multiple choices and optional custom text, or "text" for a free-text answer. Choice questions require options and may include a comment.',
    parameters: questionToolParameters,
    async execute(_id, params, signal) {
      const response = await inputs.askQuestions(params, { signal });
      if (!response) {
        return {
          content: [{ type: "text", text: "The question was canceled or interrupted." }],
          details: { status: "canceled" as const },
        };
      }
      const result = {
        status: "answered" as const,
        questions: params.questions,
        answers: response.answers,
      };
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
}
