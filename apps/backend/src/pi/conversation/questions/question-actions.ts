import type { QuestionFormSubmission } from "contracts";
import type { createQuestionRequests } from "../../extensions/question-requests";

export function questionActions(questions?: ReturnType<typeof createQuestionRequests>) {
  function service() {
    if (!questions) throw new Error("Question storage is unavailable.");
    return questions;
  }
  return {
    respondQuestion(submission: QuestionFormSubmission) {
      return service().submit(submission, { kind: "user" });
    },
    questionRecovery() {
      return service().recovery();
    },
    dismissQuestionRecovery(record: unknown) {
      return service().dismissRecovery(record);
    },
  };
}
