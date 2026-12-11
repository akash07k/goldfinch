import { isDeepStrictEqual } from "node:util";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { questionFormFromToolArguments, validateQuestionRecoveryRecord } from "contracts";
import type { createQuestionRequests } from "../../extensions/question-requests";

function originalCall(entry: SessionEntry, entries: Map<string, SessionEntry>, toolCallId: string) {
  let parent = entry.parentId;
  const visited = new Set<string>();
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    const ancestor = entries.get(parent);
    if (!ancestor) return;
    if (ancestor.type === "message" && ancestor.message.role === "assistant") {
      const call = ancestor.message.content.find(
        (part) => part.type === "toolCall" && part.id === toolCallId && part.name === "ask_user",
      );
      if (call?.type === "toolCall") return call.arguments;
    }
    parent = ancestor.parentId;
  }
}

export async function restoreRecordedQuestions(
  manager: SessionManager,
  questions: ReturnType<typeof createQuestionRequests>,
  reportError: (error: Error) => void,
) {
  const entries = manager.getEntries();
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const entry of entries) {
    if (
      entry.type !== "message" ||
      entry.message.role !== "toolResult" ||
      entry.message.toolName !== "ask_user" ||
      entry.message.isError
    )
      continue;
    const details = entry.message.details;
    if (
      !details ||
      typeof details !== "object" ||
      !("sessionId" in details) ||
      !("submissionId" in details) ||
      details.sessionId !== manager.getSessionId() ||
      typeof details.submissionId !== "string"
    )
      continue;
    try {
      const record = validateQuestionRecoveryRecord(details);
      const call = originalCall(entry, byId, entry.message.toolCallId);
      const content = entry.message.content;
      if (
        entry.message.toolCallId !== record.toolCallId ||
        !isDeepStrictEqual(questionFormFromToolArguments(call), record.form) ||
        content.length !== 1 ||
        content[0]?.type !== "text" ||
        !isDeepStrictEqual(JSON.parse(content[0].text), {
          requestId: record.requestId,
          toolCallId: record.toolCallId,
          response: record.response,
          submissionId: record.submissionId,
          provenance: record.provenance,
        })
      )
        throw new Error("Recorded question result does not match its tool call.");
      await questions.restoreRecorded(record);
    } catch {
      reportError(new Error("Cannot restore a recorded question answer."));
    }
  }
}
