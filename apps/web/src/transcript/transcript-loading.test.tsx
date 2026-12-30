// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";
import type { TranscriptMessage } from "./data/transcript-messages";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.clearAllMocks());

function messages(count: number, prefix = "message"): TranscriptMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    role: "user",
    parts: [
      { id: `${prefix}-${index}:0`, type: "text", text: `${prefix} ${index}`, streaming: false },
    ],
  }));
}

it("keeps keyboard focus in the transcript after scrolling to the end", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Transcript
          messages={messages(2)}
          history={{
            older: false,
            newer: false,
            latest: false,
            loading: false,
            onOlder: () => {},
            onNewer: () => {},
            onLatest: () => {},
          }}
        />,
      ),
    );
    const viewport = container.querySelector<HTMLElement>('[aria-label="Conversation transcript"]');
    const item = container.querySelector<HTMLElement>('[data-message-id="message-1"]');
    const button = container.querySelector<HTMLButtonElement>(
      '[data-slot="message-scroller-button"]',
    );
    const heading = container.querySelector<HTMLElement>('[data-message-heading="message-1"]');
    if (!viewport || !item || !button || !heading) throw new Error("Missing transcript controls");
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 200 },
    });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    vi.spyOn(item, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 200));
    const scroll = vi.spyOn(viewport, "scrollTo").mockImplementation(() => {});
    await act(async () => {
      viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -10 }));
      viewport.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => expect(button.getAttribute("data-active")).toBe("true"));
    button.focus();
    await act(async () => button.click());
    expect(scroll).toHaveBeenLastCalledWith({ top: 100, behavior: "smooth" });
    expect(document.activeElement).toBe(heading);
    const load = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Older messages"),
    );
    if (!load) throw new Error("Missing history control");
    load.focus();
    await act(async () => button.click());
    expect(document.activeElement).toBe(load);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it("identifies each action by its message and part on the current page", async () => {
  const all = messages(7);
  all[6] = {
    id: "assistant",
    role: "assistant",
    parts: [
      { id: "think-1", type: "thinking", text: "First", streaming: true },
      { id: "think-2", type: "thinking", text: "Second", streaming: true },
      {
        id: "tool-1",
        type: "tool",
        callId: "one",
        name: "read",
        arguments: { path: "a" },
        outcome: "success",
        result: "done",
      },
      {
        id: "tool-2",
        type: "tool",
        callId: "two",
        name: "read",
        arguments: { path: "b" },
        outcome: "success",
        result: "done",
      },
      {
        id: "code",
        type: "text",
        text: "```js\nfirst()\n```\n\n```js\nsecond()\n```",
        streaming: false,
      },
    ],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={all} />));
    const user = container.querySelector('[data-message-id="message-5"]');
    const assistant = container.querySelector('[data-message-id="assistant"]');
    if (!user || !assistant) throw new Error("Missing transcript rows");
    const action = (row: Element, text: string) =>
      [...row.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
    expect(action(user, "Copy user message")?.getAttribute("aria-label")).toBe(
      "Copy user message 6",
    );
    expect(action(assistant, "Copy assistant message")?.getAttribute("aria-label")).toBe(
      "Copy assistant message 7",
    );
    expect(action(assistant, "Usage")?.getAttribute("aria-label")).toBe(
      "Usage in assistant message 7",
    );
    expect(
      [...assistant.querySelectorAll("[data-reasoning-trigger]")].map((item) =>
        item.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Thinking in assistant message 7, part 1",
      "Thinking in assistant message 7, part 2",
    ]);
    const tools = [
      ...assistant.querySelectorAll<HTMLButtonElement>('[data-slot="trace-collapsible-trigger"]'),
    ].filter((item) => item.textContent?.includes("Completed: read"));
    expect(tools.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Completed: read in assistant message 7, part 3",
      "Completed: read in assistant message 7, part 4",
    ]);
    await act(async () => tools.forEach((tool) => tool.click()));
    expect(
      [...assistant.querySelectorAll('[data-slot="code-block-copy-button"]')].map((item) =>
        item.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Copy tool input in assistant message 7, part 3",
      "Copy tool output in assistant message 7, part 3",
      "Copy tool input in assistant message 7, part 4",
      "Copy tool output in assistant message 7, part 4",
      "Copy code block at line 1 in assistant message 7, part 5",
      "Copy code block at line 5 in assistant message 7, part 5",
    ]);
    expect(action(assistant, "Copy assistant message")?.getAttribute("aria-label")).toBe(
      "Copy assistant message 7",
    );
    expect(
      container.querySelector(
        '[data-message-id="message-3"] button[aria-label="Copy user message 4"]',
      ),
    ).not.toBeNull();
    const finished = all.map((message) =>
      message.id === "assistant"
        ? {
            ...message,
            parts: message.parts.map((part) =>
              part.type === "thinking" ? { ...part, streaming: false } : part,
            ),
          }
        : message,
    );
    await act(async () => root.render(<Transcript messages={finished} />));
    expect(
      assistant.querySelector('[data-reasoning-trigger="think-1"]')?.getAttribute("aria-label"),
    ).toBe("Reasoning in assistant message 7, part 1");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
