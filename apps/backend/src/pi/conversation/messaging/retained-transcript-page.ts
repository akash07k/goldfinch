import type { ConversationRuntime } from "../lifecycle/conversation-runtime";
import { transcriptPage, transcriptPageAfter } from "./transcript-page";

export function retainedTranscriptPage(
  retained: ReadonlyMap<string, ConversationRuntime>,
  sessionId: string,
  anchor: string,
  end: string,
  limit: number,
  newer = false,
) {
  const record = retained.get(sessionId);
  if (!record) throw new Error("The conversation is no longer open.");
  const options = { limit, anchor, end };
  if (newer) {
    if (record.transcript) return record.transcript.pageAfter(options);
    const page = transcriptPageAfter(record.manager, options);
    return { ...page, entries: page.entries.map((entry) => ({ id: entry.id, entry })) };
  }
  if (record.transcript) return record.transcript.page(options);
  const page = transcriptPage(record.manager, options);
  return { ...page, entries: page.entries.map((entry) => ({ id: entry.id, entry })) };
}
