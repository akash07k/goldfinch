// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Transcript } from "../transcript/transcript";
import { transcriptMessages } from "../transcript/data/transcript-messages";
import { readQuestionHistory } from "./question-history-data";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const form = {
  message: "Questions",
  requestedSchema: {
    fieldOrder: ["choice", "enabled", "count", "note"],
    properties: {
      choice: {
        type: "string",
        title: "Choose",
        description: "Context",
        oneOf: [{ const: "a", title: "A" }],
        optionMetadata: [{ value: "a", description: "About A", recommended: true }],
        allowComment: true,
      },
      enabled: { type: "boolean", title: "Enabled" },
      count: { type: "integer", title: "Count" },
      note: { type: "string", title: "Explain" },
    },
  },
};
const result = {
  requestId: "request",
  toolCallId: "call",
  submissionId: "submission",
  provenance: { kind: "user" },
  response: {
    outcome: "answered",
    answers: {
      choice: { kind: "selected", value: "a", comment: "Note" },
      enabled: { kind: "value", value: false },
      count: { kind: "value", value: 0 },
      note: { kind: "skipped" },
    },
  },
};

function transcript(output: string) {
  return transcriptMessages({
    sessionId: "s",
    entries: [
      {
        id: "assistant",
        entry: {
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "call", name: "ask_user", arguments: form }],
          },
        },
      },
      {
        id: "result",
        entry: {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "call",
            isError: false,
            content: [{ type: "text", text: output }],
          },
        },
      },
    ],
  });
}

it("renders recorded keyed answers as read-only history", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<Transcript messages={transcript(JSON.stringify(result))} />),
    );
    const history = container.querySelector('[aria-label="Recorded questions: Questions"]');
    expect(history?.textContent).toContain("Context");
    expect(history?.textContent).toContain("A (Recommended): About A");
    expect(history?.textContent).toContain("Answer: A");
    expect(history?.textContent).toContain("Comment: Note");
    expect(history?.textContent).toContain("Answer: false");
    expect(history?.textContent).toContain("Answer: 0");
    expect(history?.textContent).toContain("Skipped");
    expect(history?.querySelector("input, textarea, select")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("distinguishes interruption and rejects malformed or unrecorded results", async () => {
  expect(readQuestionHistory("ask_user", form, undefined, "unknown", "call")).toBeUndefined();
  expect(
    readQuestionHistory("ask_user", form, JSON.stringify(result), "success", "other"),
  ).toBeUndefined();
  expect(
    readQuestionHistory(
      "ask_user",
      form,
      JSON.stringify({
        requestId: "request",
        toolCallId: "call",
        response: { outcome: "interrupted" },
      }),
      "success",
      "call",
    )?.response,
  ).toEqual({ outcome: "interrupted" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<Transcript messages={transcript("Not a question result")} />),
    );
    expect(container.querySelector('[aria-label^="Recorded questions:"]')).toBeNull();
    expect(container.textContent).toContain("Completed: ask_user");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
