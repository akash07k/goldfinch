import { expect, it } from "vite-plus/test";
import type { ConversationEvent } from "contracts";
import { updateTranscript } from "./transcript-state";

function snapshot(streaming?: { id: string; message: unknown }): ConversationEvent {
  return {
    type: "conversation-state",
    session: {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      inputs: [],
      diagnostics: [],
      entries: [
        { id: "history", entry: { type: "message", message: { role: "user", content: "Hi" } } },
      ],
      streaming,
    },
  };
}

function event(
  messageId: string,
  value: Record<string, unknown> & { type: string },
): Extract<ConversationEvent, { type: "conversation-event" }> {
  return { type: "conversation-event", sessionId: "session", messageId, event: value };
}

function update(value: Record<string, unknown>, contentBlock?: unknown) {
  return event("live", { type: "message_update", assistantMessageEvent: value, contentBlock });
}

it("applies streaming parts in order and replaces them with the final Pi message", () => {
  let state = updateTranscript(null, snapshot());
  state = updateTranscript(
    state,
    event("live", { type: "message_start", message: { role: "assistant", content: [] } }),
  );
  state = updateTranscript(
    state,
    update({ type: "thinking_start", contentIndex: 0 }, { type: "thinking", thinking: "" }),
  );
  state = updateTranscript(
    state,
    update({ type: "thinking_delta", contentIndex: 0, delta: "Thinking" }),
  );
  state = updateTranscript(
    state,
    update({ type: "text_start", contentIndex: 1 }, { type: "text", text: "" }),
  );
  state = updateTranscript(state, update({ type: "text_delta", contentIndex: 1, delta: "Hello" }));
  expect(state?.streaming?.message).toEqual({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Thinking" },
      { type: "text", text: "Hello" },
    ],
  });
  const final = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Thinking" },
      { type: "text", text: "Hello!" },
    ],
  };
  state = updateTranscript(state, event("live", { type: "message_end", message: final }));
  expect(state?.streaming).toBeUndefined();
  expect(state?.entries.at(-1)).toEqual({ id: "live", entry: { type: "message", message: final } });
});

it("replaces state on reconnect and ignores events for an old session", () => {
  const state = updateTranscript(
    null,
    snapshot({ id: "live", message: { role: "assistant", content: [] } }),
  );
  const stale: ConversationEvent = {
    ...event("live", { type: "message_end", message: { role: "user", content: "wrong" } }),
    sessionId: "old",
  };
  expect(updateTranscript(state, stale)).toBe(state);
  const restored = updateTranscript(state, snapshot());
  expect(restored?.streaming).toBeUndefined();
  expect(restored?.entries).toHaveLength(1);
});

it("preserves tool-call order and uses the completed call and tool result", () => {
  let state = updateTranscript(
    null,
    snapshot({ id: "live", message: { role: "assistant", content: [] } }),
  );
  const toolCall = { type: "toolCall", id: "call", name: "read", arguments: { path: "a" } };
  state = updateTranscript(
    state,
    update({ type: "toolcall_start", contentIndex: 0 }, { ...toolCall, arguments: {} }),
  );
  state = updateTranscript(
    state,
    update({ type: "toolcall_delta", contentIndex: 0, delta: '{"path":"a"}' }),
  );
  state = updateTranscript(state, update({ type: "toolcall_end", contentIndex: 0, toolCall }));
  expect(state?.streaming?.message).toEqual({ role: "assistant", content: [toolCall] });
  state = updateTranscript(
    state,
    event("live", { type: "message_end", message: { role: "assistant", content: [toolCall] } }),
  );
  const result = {
    role: "toolResult",
    toolCallId: "call",
    content: [{ type: "text", text: "ok" }],
  };
  state = updateTranscript(state, event("result", { type: "message_start", message: result }));
  state = updateTranscript(state, event("result", { type: "message_end", message: result }));
  expect(state?.entries.map(({ id }) => id)).toEqual(["history", "live", "result"]);
});

it("uses authoritative block endings after reconnecting mid-stream", () => {
  let state = updateTranscript(
    null,
    snapshot({
      id: "live",
      message: { role: "assistant", content: [{ type: "text", text: "hel" }] },
    }),
  );
  state = updateTranscript(state, update({ type: "text_delta", contentIndex: 0, delta: "lo" }));
  state = updateTranscript(state, update({ type: "text_end", contentIndex: 0, content: "hello!" }));
  expect(state?.streaming?.message).toEqual({
    role: "assistant",
    content: [{ type: "text", text: "hello!" }],
  });
});

it("tracks active thinking through snapshots until the thinking block ends", () => {
  let state = updateTranscript(
    null,
    snapshot({ id: "live", message: { role: "assistant", content: [] } }),
  );
  state = updateTranscript(
    state,
    update({ type: "thinking_start", contentIndex: 0 }, { type: "thinking", thinking: "" }),
  );
  expect(state?.thinkingIndex).toBe(0);
  state = updateTranscript(
    state,
    snapshot({
      id: "live",
      message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }] },
    }),
  );
  expect(state?.thinkingIndex).toBe(0);
  state = updateTranscript(state, update({ type: "thinking_end", contentIndex: 0, content: "x" }));
  expect(state?.thinkingIndex).toBeUndefined();
});

it("reports malformed deltas instead of silently corrupting the transcript", () => {
  const state = updateTranscript(
    null,
    snapshot({ id: "live", message: { role: "assistant", content: [] } }),
  );
  expect(() =>
    updateTranscript(state, update({ type: "text_delta", contentIndex: 1, delta: "lost" })),
  ).toThrow("Invalid streamed conversation");
});

it("tracks real tool execution, preserving it across busy snapshots but clearing it on settlement", () => {
  let state = updateTranscript(null, snapshot());
  state = updateTranscript(state, event("", { type: "tool_execution_start", toolCallId: "call" }));
  expect(state?.tools?.get("call")).toBe("running");
  state = updateTranscript(state, snapshot());
  expect(state?.tools?.get("call")).toBe("running");
  state = updateTranscript(
    state,
    event("", { type: "tool_execution_end", toolCallId: "call", isError: true }),
  );
  expect(state?.tools?.get("call")).toBe("error");
  state = updateTranscript(state, event("", { type: "tool_execution_start", toolCallId: "other" }));
  state = updateTranscript(state, event("", { type: "agent_settled", aborted: true }));
  expect(state?.tools?.get("other")).toBeUndefined();
  expect(state?.tools?.get("call")).toBe("error");
});
