import type { ConversationEvent } from "contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createTranscriptFeed } from "./transcript-feed";
import type { TranscriptMessage } from "./transcript-messages";

afterEach(() => vi.useRealTimers());

it("shows streamed text in batches and a finished message at once", () => {
  vi.useFakeTimers();
  let messages: TranscriptMessage[] = [];
  const feed = createTranscriptFeed(
    (next) => {
      messages = typeof next === "function" ? next(messages) : next;
    },
    (error) => {
      throw error;
    },
  );
  const live = (value: Record<string, unknown> & { type: string }): ConversationEvent => ({
    type: "conversation-event",
    sessionId: "session",
    messageId: "live",
    event: value,
  });
  const delta = (text: string) =>
    live({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
    });
  const message = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
  const shown = () =>
    messages
      .flatMap((item) => item.parts)
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");

  feed.apply({
    type: "conversation-state",
    session: {
      sessionId: "session",
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      status: "ready",
      idle: false,
      inputs: [],
      diagnostics: [],
      entries: [],
    },
  });
  feed.apply(live({ type: "message_start", message: message("Start") }));
  feed.apply(delta(" one"));
  feed.apply(delta(" two"));
  expect(shown()).toBe("Start");
  vi.advanceTimersByTime(50);
  expect(shown()).toBe("Start one two");
  feed.apply(delta(" three"));
  feed.apply(live({ type: "message_end", message: message("Finished") }));
  expect(shown()).toBe("Finished");
  expect(vi.getTimerCount()).toBe(0);
});
