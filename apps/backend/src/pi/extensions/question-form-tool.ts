import { defineTool } from "@earendil-works/pi-coding-agent";
import { questionFormSchema, validateQuestionForm } from "contracts";
import type { createQuestionRequests } from "./question-requests";

type QuestionResult = Awaited<ReturnType<ReturnType<typeof createQuestionRequests>["ask"]>>;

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
      "Ask the user for keyed fields. Supply a message and requestedSchema.properties; choices may include labels, descriptions, recommendations, defaults, and optional comments.",
    parameters: questionFormSchema,
    async execute(toolCallId, params, signal) {
      const canAsk = captureAdmission();
      const result = await questions.ask(
        sessionId,
        toolCallId,
        validateQuestionForm(params),
        notify,
        signal,
        canAsk,
      );
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });
}
