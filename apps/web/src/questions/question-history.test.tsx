// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Transcript } from "../transcript/transcript";
import { transcriptMessages } from "../transcript/data/transcript-messages";
import { readQuestionHistory } from "./question-history-data";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const input = {
  message: "Questions",
  fields: [
    {
      key: "2",
      kind: "single",
      title: "Choose",
      description: "Context",
      options: [{ value: "a", label: "A", description: "About A", recommended: true }],
      allowComment: true,
    },
    { key: "__proto__", kind: "boolean", title: "Enabled", defaultValue: null },
    { key: "1", kind: "integer", title: "Count" },
    { key: "note", kind: "text", title: "Explain" },
  ],
};
const result = {
  requestId: "request",
  toolCallId: "call",
  submissionId: "submission",
  provenance: { kind: "user" },
  response: {
    outcome: "answered",
    answers: Object.fromEntries([
      ["2", { kind: "selected", value: "a", comment: "Note" }],
      ["__proto__", { kind: "value", value: false }],
      ["1", { kind: "value", value: 0 }],
      ["note", { kind: "skipped" }],
    ]),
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
            content: [{ type: "toolCall", id: "call", name: "ask_user", arguments: input }],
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
    if (!history) throw new Error("Missing recorded question history.");
    expect([...history.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual([
      "Choose",
      "Enabled",
      "Count",
      "Explain",
    ]);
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
  expect(readQuestionHistory("ask_user", input, undefined, "unknown", "call")).toBeUndefined();
  expect(
    readQuestionHistory("ask_user", input, JSON.stringify(result), "success", "other"),
  ).toBeUndefined();
  expect(
    readQuestionHistory(
      "ask_user",
      { message: "Questions", fields: [{ key: "2", kind: "single" }] },
      JSON.stringify(result),
      "success",
      "call",
    ),
  ).toBeUndefined();
  expect(
    readQuestionHistory(
      "ask_user",
      input,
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
