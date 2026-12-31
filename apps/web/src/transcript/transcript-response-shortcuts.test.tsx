// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";
import { transcriptMessages } from "./data/transcript-messages";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function press(target: HTMLElement, digit: string) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      altKey: true,
      key: digit,
      code: `Digit${digit}`,
    }),
  );
}

function pressLetter(target: HTMLElement, key: string) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, key }),
  );
}

async function advance() {
  for (let index = 0; index < 5; index++) {
    await act(async () => vi.advanceTimersByTimeAsync(25));
  }
}

it("navigates separate response groups after a queued user message is delivered", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  const entry = (id: string, role: string, text: string) => ({
    id,
    entry: {
      type: "message",
      message: { role, content: role === "user" ? text : [{ type: "text", text }] },
    },
  });
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("user-one", "user", "First"),
      entry("assistant-one", "assistant", "First response"),
      entry("user-queued", "user", "Queued follow-up"),
      entry("assistant-two", "assistant", "Second response"),
    ],
  });
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    editor.focus();
    await act(async () => pressLetter(editor, "u"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("user-queued");
    await act(async () => pressLetter(editor, "a"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe(
      "assistant-two:response:1",
    );
    await act(async () => {
      press(editor, "3");
      press(editor, "3");
    });
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("assistant-one");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("navigates to the nearest response from a user message heading", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const entry = (id: string, role: string) => ({
    id,
    entry: {
      type: "message",
      message: {
        role,
        content: role === "user" ? id : [{ type: "text", text: id }],
      },
    },
  });
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("first", "assistant"),
      entry("user", "user"),
      entry("second", "assistant"),
      entry("third", "assistant"),
    ],
  });
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    const heading = container.querySelector<HTMLElement>('[data-message-heading="user"]')!;
    heading.focus();
    await act(async () => pressLetter(heading, "]"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe(
      "second:response:1",
    );
    heading.focus();
    await act(async () => pressLetter(heading, "["));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe("first:response:1");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
