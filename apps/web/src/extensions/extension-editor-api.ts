import {
  validateConversationActionResult,
  validateEditorActionClaimResult,
  type AcknowledgeEditorAction,
} from "contracts";
import { postJson, requestJson } from "../platform/http";

export async function claimEditorAction(sessionId: string, id: string, review: boolean) {
  return validateEditorActionClaimResult(
    await requestJson(
      "/api/conversation/editor/claim",
      "Cannot claim extension editor update",
      postJson({ sessionId, id, review }),
    ),
  ).status;
}

export async function acknowledgeEditorAction(request: AcknowledgeEditorAction) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/editor/acknowledge",
      "Cannot acknowledge extension editor update",
      postJson(request),
    ),
  );
}
