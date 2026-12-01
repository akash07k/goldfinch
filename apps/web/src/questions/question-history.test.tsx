// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Transcript } from "../transcript/transcript";
import { transcriptMessages } from "../transcript/data/transcript-messages";
import { readQuestionHistory } from "./question-history-data";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("renders recorded answers from a restored Pi transcript as read-only history", async () => {
  const questions = [
    {
      kind: "multiple",
      question: "Choose",
      context: "Context",
      options: [{ label: "A", description: "About A", recommended: true }, { label: "B" }],
    },
    { kind: "text", question: "Explain" },
  ];
  const result = {
    status: "answered",
    questions,
    answers: [
      { selected: ["A", "B"], custom: "Other", comment: "Note", skipped: false },
      { selected: [], custom: "", comment: "", skipped: true },
    ],
  };
  const entries = [
    {
      id: "assistant",
      entry: {
        type: "message",
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call",
              name: "ask_user",
              arguments: { title: "Questions", questions },
            },
          ],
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
          content: [{ type: "text", text: JSON.stringify(result) }],
        },
      },
    },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const restored = JSON.parse(JSON.stringify(entries));
    await act(async () =>
      root.render(
        <Transcript messages={transcriptMessages({ sessionId: "s", entries: restored })} />,
      ),
    );
    const history = container.querySelector('[aria-label="Recorded questions: Questions"]');
    expect(history?.textContent).toContain("Question 1 of 2: Choose");
    expect(history?.textContent).toContain("A (Recommended): About A");
    expect(history?.textContent).toContain("Selected: A, B");
    expect(history?.textContent).toContain("Custom answer: Other");
    expect(history?.textContent).toContain("Comment: Note");
    expect(history?.textContent).toContain("Question 2 of 2: Explain");
    expect(history?.textContent).toContain("Skipped");
    expect(history?.querySelector("input, textarea, select")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not present malformed or unrecorded results as answers", async () => {
  const params = { title: "Question", questions: [{ kind: "text", question: "Why?" }] };
  expect(readQuestionHistory("ask_user", params, undefined, "unknown")).toBeUndefined();
  expect(
    readQuestionHistory("ask_user", params, "The question was canceled or interrupted.", "success"),
  ).toMatchObject({ request: { questions: params.questions } });
  const messages = transcriptMessages({
    sessionId: "s",
    entries: [
      {
        id: "assistant",
        entry: {
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "call", name: "ask_user", arguments: params }],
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
            content: [{ type: "text", text: "Not a Goldfinch result" }],
          },
        },
      },
    ],
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    expect(container.querySelector('[aria-label^="Recorded questions:"]')).toBeNull();
    expect(container.textContent).toContain("Completed: ask_user");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
