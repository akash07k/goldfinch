import type { createConversation } from "../../../pi/conversation/conversation";

export async function inspectQuitDrafts(
  conversation: ReturnType<typeof createConversation>,
): Promise<number> {
  conversation.assertEditorUpdatesSettled();
  const current = conversation.snapshot().session;
  if (current && !current.sessionFile) throw new Error("The current session has no file path");
  for (const retained of conversation.retainedHistory()) {
    if (!retained.hasMessages) continue;
    if (!retained.sessionFile) throw new Error("A retained session has no file path");
  }
  const conflict = conversation.retainedConflicts()[0];
  if (conflict) throw new Error(`${conflict.message} ${conflict.path}`);
  // The backend cannot count frontend-local drafts.
  return 0;
}
