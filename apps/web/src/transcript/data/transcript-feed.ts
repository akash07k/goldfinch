import type { ConversationEvent } from "contracts";
import type { Dispatch, SetStateAction } from "react";
import { keepUnchanged, transcriptMessages, type TranscriptMessage } from "./transcript-messages";
import { isStreamDelta, updateTranscript, type TranscriptState } from "./transcript-state";

export function createTranscriptFeed(
  setMessages: Dispatch<SetStateAction<TranscriptMessage[]>>,
  fail: (error: unknown) => void,
) {
  let current: TranscriptState | null = null;
  let pending: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(pending);
    pending = undefined;
  }
  function show() {
    cancel();
    try {
      const next = current ? transcriptMessages(current) : [];
      setMessages((previous) => keepUnchanged(previous, next));
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  }
  return {
    cancel,
    sessionId: () => current?.sessionId,
    clear() {
      cancel();
      current = null;
    },
    // Running tools and live thinking cannot be followed without a connection.
    stopActivity() {
      if (!current || (!current.tools && current.thinkingIndex === undefined)) return;
      current = { ...current, tools: undefined, thinkingIndex: undefined };
      show();
    },
    /** Returns false when the updated transcript could not be shown. */
    apply(event: ConversationEvent) {
      const next = updateTranscript(current, event);
      if (next === current && event.type !== "conversation-state") return true;
      current = next;
      if (!isStreamDelta(event)) return show();
      // Streamed text arrives far faster than it can be read or redrawn.
      pending ??= setTimeout(show, 50);
      return true;
    },
  };
}
