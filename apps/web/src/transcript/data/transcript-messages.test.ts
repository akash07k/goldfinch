import { expect, it } from "vite-plus/test";
import { keepUnchanged, transcriptMessages } from "./transcript-messages";
import type { TranscriptState } from "./transcript-state";

function entry(id: string, message: unknown) {
  return { id, entry: { type: "message", message } };
}

it("keeps the identity of messages that did not change", () => {
  const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
  const question = entry("question", { role: "user", content: "Question" });
  const answer = entry("answer", assistant("Done"));
  const project = (streamed: string) =>
    transcriptMessages({
      sessionId: "session",
      entries: [answer, question],
      streaming: { id: "live", message: assistant(streamed) },
    });
  const before = project("One");
  const after = keepUnchanged(before, project("One two"));
  expect(after[0]).toBe(before[0]);
  expect(after[1]).toBe(before[1]);
  expect(after[2]).not.toBe(before[2]);
  expect(after[2]?.parts[0]).toMatchObject({ text: "One two" });
});

it("projects shell commands without merging adjacent assistant responses", () => {
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("first", { role: "assistant", content: [{ type: "text", text: "Before" }] }),
      entry("shell", {
        role: "bashExecution",
        command: "echo hello",
        output: "hello",
        exitCode: 1,
        cancelled: false,
        truncated: true,
        fullOutputPath: "output.txt",
        excludeFromContext: true,
        timestamp: 100,
      }),
      entry("second", { role: "assistant", content: [{ type: "text", text: "After" }] }),
    ],
  });
  expect(messages.map(({ id, role }) => [id, role])).toEqual([
    ["first", "assistant"],
    ["shell", "shell"],
    ["second", "assistant"],
  ]);
  expect(messages[1]).toMatchObject({
    timestamp: 100,
    parts: [
      {
        type: "shell",
        command: "echo hello",
        output: "hello",
        exitCode: 1,
        truncated: true,
        fullOutputPath: "output.txt",
        excludeFromContext: true,
      },
    ],
  });
});

it("groups assistant messages and tool results in their original order", () => {
  const state: TranscriptState = {
    sessionId: "session",
    entries: [
      entry("user", { role: "user", content: "Question" }),
      entry("first", {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Plan" },
          { type: "text", text: "First" },
          { type: "toolCall", id: "call", name: "read", arguments: { path: "a" } },
        ],
      }),
      entry("result", {
        role: "toolResult",
        toolCallId: "call",
        isError: false,
        content: [{ type: "text", text: "Done" }],
      }),
      entry("second", { role: "assistant", content: [{ type: "text", text: "Answer" }] }),
      entry("next", { role: "user", content: "Next" }),
    ],
  };
  const messages = transcriptMessages(state);
  expect(messages.map(({ id, role }) => [id, role])).toEqual([
    ["user", "user"],
    ["first", "assistant"],
    ["next", "user"],
  ]);
  expect(messages[1]?.parts).toEqual([
    { id: "first:0", type: "thinking", text: "Plan", streaming: false },
    { id: "first:1", type: "text", text: "First", streaming: false },
    {
      id: "first:2",
      type: "tool",
      callId: "call",
      name: "read",
      arguments: { path: "a" },
      outcome: "success",
      result: "Done",
    },
    { id: "second:0", type: "text", text: "Answer", streaming: false },
  ]);
  expect(messages[1]?.segments?.map(({ sourceId, parts }) => [sourceId, parts])).toEqual([
    ["first", messages[1]?.parts.slice(0, 3)],
    ["second", messages[1]?.parts.slice(3)],
  ]);
  expect(messages[1]?.segments?.[0]?.parts[2]).toMatchObject({
    outcome: "success",
    result: "Done",
  });
});

it("retains a distinct target for an empty assistant response", () => {
  const [message] = transcriptMessages({
    sessionId: "session",
    entries: [entry("empty", { role: "assistant", content: [], stopReason: "aborted" })],
  });
  expect(message?.segments).toEqual([
    { id: "empty:response:1", sourceId: "empty", extension: false, parts: [] },
  ]);
});

it("uses message timestamps and keeps the first assistant timestamp for a grouped response", () => {
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("user", { role: "user", content: "Question", timestamp: 100 }),
      entry("first", { role: "assistant", content: [], timestamp: 200 }),
      entry("second", { role: "assistant", content: [], timestamp: 300 }),
      entry("next", { role: "user", content: "Next", timestamp: "invalid" }),
      entry("missing", { role: "assistant", content: [] }),
      entry("later", { role: "assistant", content: [], timestamp: 400 }),
    ],
  });
  expect(messages.map((message) => message.timestamp)).toEqual([100, 200, undefined, undefined]);
});

it("does not claim a missing tool result is still running", () => {
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("assistant", {
        role: "assistant",
        content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
      }),
    ],
  });
  expect(messages[0]?.parts[0]).toMatchObject({ type: "tool", outcome: "unknown" });
});

it("shows observed tool execution and lets a persisted result override the live outcome", () => {
  const entries = [
    entry("assistant", {
      role: "assistant",
      content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
    }),
  ];
  const tools = new Map([["call", "running" as const]]);
  expect(transcriptMessages({ sessionId: "session", entries, tools })[0]?.parts[0]).toMatchObject({
    outcome: "running",
  });
  entries.push(
    entry("result", {
      role: "toolResult",
      toolCallId: "call",
      isError: true,
      content: [{ type: "text", text: "Stopped" }],
    }),
  );
  expect(transcriptMessages({ sessionId: "session", entries, tools })[0]?.parts[0]).toMatchObject({
    outcome: "error",
    result: "Stopped",
  });
});

it("includes a restored in-progress message and the reported tool failure", () => {
  const state: TranscriptState = {
    sessionId: "session",
    entries: [
      entry("assistant", {
        role: "assistant",
        content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
      }),
      entry("result", {
        role: "toolResult",
        toolCallId: "call",
        isError: true,
        content: [{ type: "text", text: "Failed" }],
      }),
    ],
    streaming: {
      id: "live",
      message: { role: "assistant", content: [{ type: "text", text: "Partial" }] },
    },
  };
  const messages = transcriptMessages(state);
  expect(messages[0]?.parts).toEqual([
    {
      id: "assistant:0",
      type: "tool",
      callId: "call",
      name: "read",
      arguments: {},
      outcome: "error",
      result: "Failed",
    },
    { id: "live:0", type: "text", text: "Partial", streaming: true },
  ]);
});

it("includes visible extension messages while ignoring hidden ones", () => {
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      { id: "hidden", entry: { type: "custom_message", display: false, content: "Hidden" } },
      { id: "visible", entry: { type: "custom_message", display: true, content: "Notice" } },
    ],
  });

  expect(messages).toEqual([
    {
      id: "visible",
      role: "assistant",
      parts: [{ id: "visible:0", type: "text", text: "Notice", extension: true, streaming: false }],
      segments: [
        {
          id: "visible:response:1",
          sourceId: "visible",
          extension: true,
          parts: [
            { id: "visible:0", type: "text", text: "Notice", extension: true, streaming: false },
          ],
        },
      ],
    },
  ]);
});

it("shows a pre-persisted live extension once without merging identical entries", () => {
  const custom = {
    role: "custom",
    customType: "notice",
    display: true,
    content: "Same",
  };
  const entries = [
    { id: "earlier", entry: { ...custom, type: "custom_message" } },
    { id: "live", entry: { ...custom, type: "custom_message" } },
  ];
  const messages = transcriptMessages({
    sessionId: "session",
    entries,
    streaming: { id: "live", message: custom },
  });
  expect(messages[0]?.parts.map((part) => part.type === "text" && part.text)).toEqual([
    "Same",
    "Same",
  ]);
  expect(messages[0]?.segments?.map((segment) => segment.sourceId)).toEqual(["earlier", "live"]);
  expect(messages[0]?.parts.map((part) => part.type === "text" && part.streaming)).toEqual([
    false,
    true,
  ]);
});

it("keeps a failed attempt visible even when the provider gives no detail", () => {
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("failed", { role: "assistant", content: [], stopReason: "error" }),
      entry("detail", {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "Denied",
      }),
    ],
  });
  expect(messages[0]?.parts.map((part) => part.type === "text" && part.text)).toEqual([
    "Response attempt failed.",
    "Response attempt failed: Denied",
  ]);
});
