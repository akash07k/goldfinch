import { defineTool } from "@earendil-works/pi-coding-agent";
import {
  prepareQuestionToolArguments,
  questionFormFromToolArguments,
  questionToolSchema,
  type QuestionForm,
} from "contracts";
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
  onInterrupted: (toolCallId: string) => void = () => {},
) {
  return defineTool<typeof questionToolSchema, QuestionResult>({
    name: "ask_user",
    label: "Ask user",
    description:
      "Ask the user for fields in display order. Give each field a distinct key and kind: text, single, multi, boolean, number, or integer. Single and multi fields require options with distinct values and labels. Use defaultValue for a single value or defaultValues for multi; required and strict validation are opt-in. Options may include descriptions and recommendations, and fields may allow comments. Optional context at form or field level supports Markdown; keep essential questions and consequences visible outside context.",
    promptSnippet: "Ask the user to resolve decisions or provide required authorization.",
    promptGuidelines: [
      "Use ask_user for unresolved material decisions or missing required authorization; wait for its answer before dependent actions.",
    ],
    parameters: questionToolSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },
    prepareArguments(input) {
      const args = prepareQuestionToolArguments(input);
      questionFormFromToolArguments(args);
      return args;
    },
    async execute(toolCallId, params, signal) {
      const canAsk = captureAdmission();
      const form = questionFormFromToolArguments(params);
      const result = await questions.ask(sessionId, toolCallId, form, notify, signal, canAsk);
      if (result.response.outcome === "interrupted") onInterrupted(toolCallId);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: { ...result, sessionId, form },
      };
    },
  });
}
