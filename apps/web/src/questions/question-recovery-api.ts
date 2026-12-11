import {
  validateQuestionRecoveryDismissResult,
  validateQuestionRecoveryList,
  type QuestionRecoveryRecord,
} from "contracts";
import { postJson, requestJson } from "../platform/http";

export async function loadQuestionRecovery() {
  return validateQuestionRecoveryList(
    await requestJson("/api/conversation/question-recovery", "Cannot load saved answers"),
  );
}

export async function dismissQuestionRecovery(record: QuestionRecoveryRecord) {
  return validateQuestionRecoveryDismissResult(
    await requestJson(
      "/api/conversation/question-recovery-dismiss",
      "Cannot dismiss saved answer",
      postJson(record),
    ),
  ).status;
}
