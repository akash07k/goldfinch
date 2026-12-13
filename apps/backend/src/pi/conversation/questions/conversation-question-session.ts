import { createQuestionFormTool } from "../../extensions/question-form-tool";
import type { createQuestionRequests } from "../../extensions/question-requests";
import type { ConversationRuntime } from "../lifecycle/conversation-runtime";

export function attachQuestionSession(
  record: ConversationRuntime,
  questions: ReturnType<typeof createQuestionRequests>,
  notify: () => void,
  admissionOpen: () => boolean,
) {
  const sessionId = record.manager.getSessionId();
  let generation = 0;
  record.questions = {
    pending: () => questions.pending(sessionId),
    interruptAll: () => {
      generation++;
      return questions.interruptSession(sessionId);
    },
  };
  return createQuestionFormTool(
    questions,
    sessionId,
    notify,
    () => {
      const captured = generation;
      return () =>
        captured === generation &&
        admissionOpen() &&
        !record.stopping &&
        !record.release &&
        !record.handoff?.controller.signal.aborted;
    },
    (toolCallId) => record.interruptedToolCalls.add(toolCallId),
  );
}
