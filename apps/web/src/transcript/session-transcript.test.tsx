// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationState, ReadingSettings } from "contracts";
import { expect, it } from "vite-plus/test";
import { SessionTranscript } from "./session-transcript";
import type { TranscriptMessage } from "./data/transcript-messages";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("provides an inline question target even without transcript messages", async () => {
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    questions: [
      {
        method: "question-form",
        id: "request",
        sessionId: "session",
        toolCallId: "tool",
        form: { message: "Question", requestedSchema: { fieldOrder: [], properties: {} } },
      },
    ],
    diagnostics: [],
    entries: [],
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let target: HTMLDivElement | null = null;
  try {
    await act(async () =>
      root.render(
        <SessionTranscript
          session={session}
          messages={[]}
          questionPresentation="inline"
          inlineQuestionsRef={(element) => {
            target = element;
          }}
        />,
      ),
    );
    expect(target).toBeInstanceOf(HTMLDivElement);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("updates untouched reasoning when the opt-in changes", async () => {
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    diagnostics: [],
    entries: [],
    hideThinkingBlock: false,
  };
  const messages: TranscriptMessage[] = [
    {
      id: "assistant",
      role: "assistant",
      parts: [{ id: "reason", type: "thinking", text: "Plan", streaming: true }],
    },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (respectPiReasoningVisibility: boolean) => (
    <SessionTranscript
      session={session}
      messages={messages}
      reading={{ respectPiReasoningVisibility }}
      questionPresentation="modal"
      inlineQuestionsRef={null}
    />
  );
  try {
    await act(async () => root.render(render(false)));
    const trigger = container.querySelector<HTMLButtonElement>('[data-reasoning-trigger="reason"]');
    if (!trigger) throw new Error("Missing reasoning trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => root.render(render(true)));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () => root.render(render(false)));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  [undefined, false, true, false],
  [true, false, true, false],
  [false, false, true, false],
  [undefined, true, true, false],
  [true, true, true, false],
  [false, true, true, true],
  [undefined, false, false, false],
] as const)(
  "uses Pi hide=%s, opt-in=%s and streaming=%s to determine default visibility",
  async (hidden, optIn, streaming, expected) => {
    const session: NonNullable<ConversationState["session"]> = {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      inputs: [],
      diagnostics: [],
      entries: [],
      ...(hidden === undefined ? {} : { hideThinkingBlock: hidden }),
    };
    const messages: TranscriptMessage[] = [
      {
        id: "assistant",
        role: "assistant",
        parts: [{ id: "reason", type: "thinking", text: "Plan", streaming }],
      },
    ];
    const reading: ReadingSettings = { respectPiReasoningVisibility: optIn };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <SessionTranscript
            session={session}
            messages={messages}
            reading={reading}
            questionPresentation="modal"
            inlineQuestionsRef={null}
          />,
        ),
      );
      const trigger = container.querySelector<HTMLButtonElement>(
        '[data-reasoning-trigger="reason"]',
      );
      if (!trigger) throw new Error("Missing reasoning trigger");
      expect(trigger.getAttribute("aria-expanded")).toBe(String(expected));
      await act(async () => trigger.click());
      await act(async () =>
        root.render(
          <SessionTranscript
            session={{ ...session, hideThinkingBlock: !hidden }}
            messages={messages}
            reading={{ respectPiReasoningVisibility: !optIn }}
            questionPresentation="modal"
            inlineQuestionsRef={null}
          />,
        ),
      );
      expect(trigger.getAttribute("aria-expanded")).toBe(String(!expected));
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);
