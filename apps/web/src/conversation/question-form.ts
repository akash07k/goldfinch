import { validateQuestionFormSubmissionResult, type QuestionFormSubmission } from "contracts";
import { postJson, requestJson } from "../platform/http";

export async function submitQuestionForm(submission: QuestionFormSubmission) {
  return validateQuestionFormSubmissionResult(
    await requestJson(
      "/api/conversation/question-response",
      "Cannot answer the question",
      postJson(submission),
    ),
  ).status;
}
