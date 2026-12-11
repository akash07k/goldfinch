import { defineTool } from "@earendil-works/pi-coding-agent";
import {
  answerRelayedQuestionSchema,
  listPendingQuestionsSchema,
  requestQuestionRelaySchema,
} from "contracts";
import type { createQuestionRelay } from "./question-relay";

type Relay = ReturnType<typeof createQuestionRelay>;

export function createQuestionRelayTools(relay: Relay, destination: string) {
  return [
    defineTool({
      name: "list_pending_questions",
      label: "List pending questions",
      description:
        "List identities of pending questions in other retained sessions. Question contents require separate user approval.",
      parameters: listPendingQuestionsSchema,
      async execute() {
        const result = relay.list(destination);
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
      },
    }),
    defineTool({
      name: "request_question_relay",
      label: "Request question relay",
      description:
        "Ask the user to approve receiving the specified pending question from another session.",
      parameters: requestQuestionRelaySchema,
      async execute(_toolCallId, params, signal) {
        const result = await relay.open(destination, params.sessionId, params.requestId, signal);
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
      },
    }),
    defineTool({
      name: "answer_relayed_question",
      label: "Answer relayed question",
      description:
        "Propose an exact answer to an approved relay. The user must separately authorize the answer before it is submitted.",
      parameters: answerRelayedQuestionSchema,
      async execute(_toolCallId, params, signal) {
        const result = await relay.answer(destination, params.relayId, params.submission, signal);
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
      },
    }),
  ];
}
