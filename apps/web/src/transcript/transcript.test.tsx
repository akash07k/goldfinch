// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";
import type { TranscriptMessage } from "./data/transcript-messages";
import { toastForeground } from "../feedback/foreground-toast";
import { notificationDelivery } from "../notifications/notification-client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("displays shell output, cancellation, and context exclusion accessibly", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Transcript
          messages={[
            {
              id: "shell",
              role: "shell",
              parts: [
                {
                  id: "shell:0",
                  type: "shell",
                  command: "echo hello",
                  output: "partial output",
                  cancelled: true,
                  truncated: true,
                  fullOutputError: "disk full",
                  excludeFromContext: true,
                },
              ],
            },
          ]}
        />,
      ),
    );
    expect(container.querySelector("[data-message-heading]")?.textContent).toBe("Shell");
    expect(container.textContent).toContain("Canceled (excluded from model context)");
    expect(container.textContent).toContain("Cannot save full output: disk full");
    expect(
      container.querySelector('[aria-label="Shell command in shell message 1, part 1"]')
        ?.textContent,
    ).toContain("echo hello");
    expect(
      container.querySelector('[aria-label="Shell output in shell message 1, part 1"]')
        ?.textContent,
    ).toContain("partial output");
    expect(container.querySelector('button[aria-label="Copy shell message 1"]')).not.toBeNull();
    const buttons = [...container.querySelectorAll('[data-slot="code-block-copy-button"]')];
    expect(buttons.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Copy shell command in shell message 1, part 1",
      "Copy shell output in shell message 1, part 1",
    ]);
    expect(buttons.every((item) => !item.hasAttribute("aria-description"))).toBe(true);
    expect([...container.querySelectorAll("pre")].map((item) => item.tabIndex)).toEqual([0, 0]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("applies the heading preference to message text and reasoning", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const messages: TranscriptMessage[] = [
    {
      id: "a",
      role: "assistant",
      parts: [
        { id: "a:0", type: "thinking", text: "# Plan", streaming: true },
        { id: "a:1", type: "text", text: "# Answer", streaming: false },
      ],
    },
  ];
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    expect(
      [...container.querySelectorAll("h3")]
        .map((item) => item.textContent)
        .filter((text) => text !== "Usage"),
    ).toEqual(["Plan", "Answer"]);
    await act(async () => root.render(<Transcript messages={messages} headingLevels="authored" />));
    expect([...container.querySelectorAll("h1")].map((item) => item.textContent)).toEqual([
      "Plan",
      "Answer",
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows local timestamps in programmatically focusable message headings", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 6, 7, 12, 0));
  const today = new Date(2026, 6, 7, 10, 30);
  const older = new Date(2026, 6, 6, 9, 15);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Transcript
          messages={[
            { id: "today", role: "user", timestamp: today.getTime(), parts: [] },
            { id: "older", role: "assistant", timestamp: older.getTime(), parts: [] },
          ]}
        />,
      ),
    );
    const headings = [...container.querySelectorAll<HTMLHeadingElement>("[data-message-heading]")];
    expect(headings.map((item) => item.tabIndex)).toEqual([-1, -1]);
    expect(headings[0]?.querySelector("time")?.textContent).toBe(
      today.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
    );
    expect(headings[1]?.querySelector("time")?.textContent).toBe(
      older.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    );
    headings[0]?.focus();
    expect(document.activeElement).toBe(headings[0]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it("labels reasoning and tool regions and closes only the focused disclosure on bare Escape", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Transcript
          messages={[
            {
              id: "assistant",
              role: "assistant",
              parts: [
                {
                  id: "reason",
                  type: "thinking",
                  text: "[Read](https://example.com)\n\n```js\nfirst()\n```",
                  streaming: true,
                },
                {
                  id: "tool",
                  type: "tool",
                  callId: "call",
                  name: "read",
                  arguments: { path: "a" },
                  outcome: "success",
                  result: "done",
                },
              ],
            },
          ]}
        />,
      ),
    );
    const reason = container.querySelector<HTMLElement>(
      '[role="region"][aria-label="Reasoning in assistant message 1, part 1"]',
    );
    const reasonTrigger = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.includes("Thinking"),
    );
    const link = reason?.querySelector<HTMLAnchorElement>("a");
    if (!reason || !link || !reasonTrigger) throw new Error("Missing reasoning disclosure");
    expect(
      reason.querySelector(
        '[role="region"][aria-label="Code block in segment 2, line 1 in reasoning in assistant message 1, part 1"]',
      ),
    ).not.toBeNull();
    expect(reasonTrigger.getAttribute("aria-label")).toBe(
      "Thinking in assistant message 1, part 1",
    );
    link.focus();
    await act(async () =>
      link.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", shiftKey: true, bubbles: true }),
      ),
    );
    expect(reasonTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(link);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    try {
      await act(async () =>
        link.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      expect(reasonTrigger.getAttribute("aria-expanded")).toBe("true");
    } finally {
      dialog.remove();
    }
    await act(async () =>
      link.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(reasonTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(reasonTrigger);

    const toolTrigger = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
      item.textContent?.includes("Completed: read"),
    );
    if (!toolTrigger) throw new Error("Missing tool disclosure");
    await act(async () => {
      reasonTrigger.click();
      toolTrigger.click();
    });
    const tool = container.querySelector<HTMLElement>(
      '[role="region"][aria-label="read tool call in assistant message 1, part 2"]',
    );
    expect(tool?.querySelector('[role="region"]')).toBeNull();
    expect(
      [...(tool?.querySelectorAll('[data-slot="code-block-title"]') ?? [])].map(
        (item) => item.textContent,
      ),
    ).toEqual(["Input", "Output"]);
    expect(
      [...(tool?.querySelectorAll('[data-slot="code-block-copy-button"]') ?? [])].map((item) =>
        item.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Copy tool input in assistant message 1, part 2",
      "Copy tool output in assistant message 1, part 2",
    ]);
    const code = tool?.querySelectorAll<HTMLElement>("pre")[1];
    if (!code) throw new Error("Missing tool output");
    expect(code.tabIndex).toBe(0);
    code.focus();
    await act(async () =>
      code.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(toolTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(reasonTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toolTrigger);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

