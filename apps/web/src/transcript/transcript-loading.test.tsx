// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../feedback/foreground-announcement";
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

function ids(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-message-id]")].map(
    (element) => element.dataset.messageId,
  );
}

it("keeps keyboard focus in the transcript after scrolling to the end", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={messages(2)} />));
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
      item.textContent?.includes("Load older messages"),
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

it("loads older messages in bounded batches without replacing loaded messages or moving focus", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={messages(7)} loadSize={2} />));
    expect(ids(container)).toEqual(["message-5", "message-6"]);
    expect(container.textContent).toContain("heading navigation cover loaded messages only");
    const existing = container.querySelector('[data-message-id="message-5"]');
    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Load older messages"),
    );
    if (!button) throw new Error("Missing load control");
    button.focus();
    await act(async () => {
      button.click();
      button.click();
    });
    expect(ids(container)).toEqual(["message-3", "message-4", "message-5", "message-6"]);
    expect(container.querySelector('[data-message-id="message-5"]')).toBe(existing);
    expect(document.activeElement).toBe(button);
    expect(announceForeground).not.toHaveBeenCalledWith("Loading older messages.");
    expect(announceForeground).toHaveBeenCalledWith("Older messages loaded.");
    await act(async () => button.click());
    await act(async () => button.click());
    expect(ids(container)).toEqual(messages(7).map((message) => message.id));
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(container.textContent).not.toContain("All newer messages are loaded.");
    const newer = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Load newer messages"),
    );
    expect(newer).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("loads on approaching the older boundary and retains loaded messages across updates", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const initial = messages(6);
  try {
    await act(async () => root.render(<Transcript messages={initial} loadSize={2} />));
    const viewport = container.querySelector<HTMLElement>('[aria-label="Conversation transcript"]');
    if (!viewport) throw new Error("Missing transcript viewport");
    await act(async () => {
      viewport.scrollTop = 500;
      viewport.dispatchEvent(new Event("scroll"));
      viewport.scrollTop = 100;
      viewport.dispatchEvent(new Event("scroll"));
    });
    expect(ids(container)).toEqual(["message-2", "message-3", "message-4", "message-5"]);
    await act(async () =>
      root.render(<Transcript messages={[...initial, ...messages(1, "new")]} loadSize={1} />),
    );
    expect(ids(container)).toEqual(["message-2", "message-3", "message-4", "message-5", "new-0"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("starts a fresh loaded range when the session changes", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<Transcript key="one" messages={messages(4)} loadSize={2} />),
    );
    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Load older messages"),
    );
    if (!button) throw new Error("Missing load control");
    await act(async () => button.click());
    await act(async () =>
      root.render(<Transcript key="two" messages={messages(5, "other")} loadSize={2} />),
    );
    expect(ids(container)).toEqual(["other-3", "other-4"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("identifies each action by its full-transcript message and part after loading history", async () => {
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
    await act(async () => root.render(<Transcript messages={all} loadSize={2} />));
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
    const load = action(container, "Load older messages");
    if (!load) throw new Error("Missing history control");
    await act(async () => load.click());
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
    await act(async () => root.render(<Transcript messages={finished} loadSize={2} />));
    expect(
      assistant.querySelector('[data-reasoning-trigger="think-1"]')?.getAttribute("aria-label"),
    ).toBe("Reasoning in assistant message 7, part 1");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
