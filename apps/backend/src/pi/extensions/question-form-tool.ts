import { defineTool } from "@earendil-works/pi-coding-agent";
import { questionFormSchema, validateQuestionForm, type QuestionForm } from "contracts";
import type { createQuestionRequests } from "./question-requests";

type QuestionResult = Awaited<ReturnType<ReturnType<typeof createQuestionRequests>["ask"]>> & {
  sessionId: string;
  form: QuestionForm;
};

export function createQuestionFormTool(
  questions: ReturnType<typeof createQuestionRequests>,
  sessionId: string,
  notify: () => void,
  captureAdmission: () => () => boolean = () => () => true,
) {
  return defineTool<typeof questionFormSchema, QuestionResult>({
    name: "ask_user",
    label: "Ask user",
    description:
      "Ask the user for keyed fields. Supply a message and requestedSchema with fieldOrder and properties; choices may include labels, descriptions, recommendations, defaults, and optional comments.",
    parameters: questionFormSchema,
    async execute(toolCallId, params, signal) {
      const canAsk = captureAdmission();
      const form = validateQuestionForm(params);
      const result = await questions.ask(sessionId, toolCallId, form, notify, signal, canAsk);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: { ...result, sessionId, form },
      };
    },
  });
}
