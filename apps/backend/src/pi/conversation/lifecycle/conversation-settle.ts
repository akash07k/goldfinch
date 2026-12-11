import type { ConversationRuntime } from "./conversation-runtime";
import { hasPendingRequests } from "./conversation-runtime";

async function waitFor<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  if (signal.aborted) throw new Error("Handoff generation canceled.");
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new Error("Handoff generation canceled."));
    signal.addEventListener("abort", cancel, { once: true });
    void pending.then(
      (value) => {
        signal.removeEventListener("abort", cancel);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", cancel);
        reject(error);
      },
    );
  });
}

export async function settleConversation(
  record: ConversationRuntime,
  valid: () => void,
  hasPendingRecall: () => boolean,
  options: { pendingMessage: string; signal?: AbortSignal },
) {
  const session = record.session;
  if (!session) throw new Error("The conversation is no longer open.");
  do {
    await waitFor(
      Promise.allSettled([
        ...record.submissions,
        ...record.modelChanges,
        ...(record.preflightDone ? [record.preflightDone] : []),
        ...(record.compactionFlush ? [record.compactionFlush] : []),
      ]),
      options.signal,
    );
    await waitFor(session.waitForIdle(), options.signal);
    valid();
  } while (record.submissions.size || record.modelChanges.size || record.compactionFlush);
  if (
    hasPendingRecall() ||
    hasPendingRequests(record) ||
    session.pendingMessageCount ||
    record.compactionMessages.length
  )
    throw new Error(options.pendingMessage);
}
