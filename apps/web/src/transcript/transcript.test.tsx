// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";
import { transcriptMessages, type TranscriptMessage } from "./data/transcript-messages";
import { toastForeground } from "../feedback/foreground-toast";
import { notificationDelivery } from "../notifications/notification-client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("renders and copies individual responses while retaining the whole assistant turn", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      {
        id: "first",
        entry: {
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "# First" }] },
        },
      },
      {
        id: "second",
        entry: {
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "Second" }] },
        },
      },
    ],
  });
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    expect(
      [...container.querySelectorAll("[data-segment-heading]")].map((item) => item.textContent),
    ).toEqual(["Assistant response 1", "Assistant response 2"]);
    expect(container.querySelector("h4")?.textContent).toBe("First");
    const response = container.querySelector<HTMLButtonElement>(
      '[aria-label="Copy response text 2, assistant message 1"]',
    )!;
    await act(async () => response.click());
    expect(writeText).toHaveBeenLastCalledWith("Second");
    const whole = container.querySelector<HTMLButtonElement>(
      '[aria-label="Copy assistant message 1"]',
    )!;
    await act(async () => whole.click());
    expect(writeText).toHaveBeenLastCalledWith("# First\n\nSecond");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("does not copy an empty response over the clipboard", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      {
        id: "thinking",
        entry: {
          type: "message",
          message: { role: "assistant", content: [{ type: "thinking", thinking: "Thinking" }] },
        },
      },
    ],
  });
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    const response = container.querySelector<HTMLButtonElement>(
      '[aria-label="Copy response text 1, assistant message 1, excludes reasoning and tool activity"]',
    )!;
    expect(response.getAttribute("aria-disabled")).toBe("true");
    expect(container.textContent).toContain("No response text to copy.");
    response.click();
    expect(writeText).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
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
      container.querySelector('[aria-label="Truncated shell output in shell message 1, part 1"]')
        ?.textContent,
    ).toContain("partial output");
    expect(container.querySelector('button[aria-label="Copy shell message 1"]')).not.toBeNull();
    const buttons = [...container.querySelectorAll('[data-slot="code-block-copy-button"]')];
    expect(buttons.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Copy shell command in shell message 1, part 1",
      "Copy truncated shell output in shell message 1, part 1",
    ]);
    expect(buttons.every((item) => !item.hasAttribute("aria-description"))).toBe(true);
    expect([...container.querySelectorAll("pre")].map((item) => item.tabIndex)).toEqual([0, 0]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("segments large tool and shell output without changing their full copy text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const output = `${"x".repeat(12000)}tail`;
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
                  command: "echo",
                  output,
                  cancelled: false,
                  truncated: false,
                  excludeFromContext: false,
                },
              ],
            },
            {
              id: "assistant",
              role: "assistant",
              parts: [
                {
                  id: "tool",
                  type: "tool",
                  callId: "call",
                  name: "read",
                  arguments: {},
                  outcome: "success",
                  result: output,
                },
              ],
            },
          ]}
        />,
      ),
    );
    const tool = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Completed: read in assistant message 2, part 1"]',
    );
    if (!tool) throw new Error("Missing tool disclosure");
    await act(async () => tool.click());
    const shellNext = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Next segment in Shell output in shell message 1, part 1"]',
    );
    const toolNext = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Next segment in Tool output in assistant message 2, part 1"]',
    );
    if (!shellNext || !toolNext) throw new Error("Missing output segment controls");
    await act(async () => {
      shellNext.click();
      toolNext.click();
    });
    expect(
      container.querySelector('[aria-label="Shell output in shell message 1, part 1"] pre')
        ?.textContent,
    ).toBe("tail");
    const copy = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy tool output in assistant message 2, part 1"]',
    );
    if (!copy) throw new Error("Missing output copy control");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith(output);
    const shellCopy = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy shell output in shell message 1, part 1"]',
    )!;
    await act(async () => shellCopy.click());
    expect(writeText).toHaveBeenLastCalledWith(output);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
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
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-reasoning-trigger="a:0"]')?.click(),
    );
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
    const activityTrigger = container.querySelector<HTMLButtonElement>("[data-activity-trigger]")!;
    await act(async () => activityTrigger.click());
    const reasonTrigger = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.includes("Thinking"),
    );
    await act(async () => reasonTrigger?.click());
    const openedReason = container.querySelector<HTMLElement>(
      '[role="region"][aria-label="Reasoning in assistant message 1, part 1"]',
    );
    const link = openedReason?.querySelector<HTMLAnchorElement>("a");
    if (!openedReason || !link || !reasonTrigger) throw new Error("Missing reasoning disclosure");
    expect(
      openedReason.querySelector(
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

it("renders non-live semantic messages, ordered activity and a whole-message copy action", async () => {
  const record = vi.spyOn(notificationDelivery, "record");
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <Transcript
        messages={[
          {
            id: "u",
            role: "user",
            parts: [{ id: "u:0", type: "text", text: "Question", streaming: false }],
          },
          {
            id: "a",
            role: "assistant",
            parts: [
              { id: "a:0", type: "thinking", text: "Plan", streaming: true },
              { id: "a:extra", type: "thinking", text: "Check", streaming: false },
              { id: "a:1", type: "text", text: "First", streaming: false },
              {
                id: "a:2",
                type: "tool",
                callId: "c",
                name: "read",
                arguments: {},
                outcome: "unknown",
              },
              { id: "a:3", type: "text", text: "Answer", streaming: false },
            ],
          },
        ]}
      />,
    ),
  );
  expect([...container.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual([
    "You",
    "Assistant",
  ]);
  expect(container.querySelector('[role="log"]')).toBeNull();
  expect(container.querySelector('[aria-live="off"]')).not.toBeNull();
  const viewport = container.querySelector<HTMLElement>(
    '[role="region"][aria-label="Conversation transcript"]',
  );
  expect(viewport?.tabIndex).toBe(-1);
  viewport?.focus();
  expect(document.activeElement).toBe(viewport);
  const userCopy = viewport?.querySelector<HTMLButtonElement>("button");
  userCopy?.focus();
  expect(document.activeElement).toBe(userCopy);
  expect(container.textContent).toContain("Outcome unknown: read");
  const thinking = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Thinking"),
  );
  expect(thinking?.getAttribute("aria-expanded")).toBe("false");
  const tool = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Outcome unknown: read"),
  );
  expect(tool?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => tool?.click());
  const copyCode = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Copy tool input in assistant message 2, part 4"]',
  );
  if (!copyCode) throw new Error("Tool code copy button not found");
  await act(async () => copyCode.click());
  expect(writeText).toHaveBeenCalledWith("{}");
  expect(toastForeground).toHaveBeenCalledWith("Code copied.", "success");
  expect(container.querySelector('[aria-live="polite"]')).toBeNull();
  const copy = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Copy assistant message",
  );
  if (!copy) throw new Error("Copy button not found");
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledWith("Plan\n\nCheck\n\nFirst\n\nread\n{}\n\nAnswer");
  expect(toastForeground).toHaveBeenCalledWith("Message copied.", "success");
  expect(record).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("labels absent and empty tool data without changing copied output", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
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
                  id: "missing",
                  type: "tool",
                  callId: "1",
                  name: "read",
                  arguments: undefined,
                  outcome: "running",
                },
                {
                  id: "empty",
                  type: "tool",
                  callId: "2",
                  name: "read",
                  arguments: undefined,
                  outcome: "success",
                  result: "",
                },
              ],
            },
          ]}
        />,
      ),
    );
    const triggers = container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="trace-collapsible-trigger"]',
    );
    await act(async () => triggers.forEach((trigger) => trigger.click()));
    const missing = container.querySelector(
      '[role="region"][aria-label="read tool call in assistant message 1, part 1"]',
    );
    const empty = container.querySelector(
      '[role="region"][aria-label="read tool call in assistant message 1, part 2"]',
    );
    expect(missing?.textContent).toContain("No tool input or output available.");
    expect(missing?.querySelector('[data-slot="code-block-copy-button"]')).toBeNull();
    expect(empty?.querySelector('[data-slot="code-block-title"]')?.textContent).toBe("Output");
    const copy = empty?.querySelector<HTMLButtonElement>(
      '[aria-label="Copy tool output in assistant message 1, part 2"]',
    );
    if (!copy) throw new Error("Missing empty output copy button");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith("");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps long wrapped tool input and output focusable and copies the original values", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const input = { command: `echo ${"x".repeat(5000)}`, timeout: 1000 };
  const output = "output ".repeat(1000);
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
                  id: "tool",
                  type: "tool",
                  callId: "call",
                  name: "bash",
                  arguments: input,
                  outcome: "success",
                  result: output,
                },
              ],
            },
          ]}
        />,
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-slot="trace-collapsible-trigger"]',
    );
    if (!trigger) throw new Error("Missing tool trigger");
    await act(async () => trigger.click());
    const tool = container.querySelector(
      '[role="region"][aria-label="bash tool call in assistant message 1, part 1"]',
    );
    const blocks = [...(tool?.querySelectorAll<HTMLPreElement>("pre") ?? [])];
    expect(blocks.map((block) => [block.tabIndex, block.dataset.wrap])).toEqual([
      [0, "true"],
      [0, "true"],
    ]);
    const buttons = tool?.querySelectorAll<HTMLButtonElement>(
      '[data-slot="code-block-copy-button"]',
    );
    if (buttons?.length !== 2) throw new Error("Missing tool copy buttons");
    await act(async () => buttons[0]?.click());
    await act(async () => buttons[1]?.click());
    expect(writeText).toHaveBeenNthCalledWith(1, JSON.stringify(input, null, 2));
    expect(writeText).toHaveBeenNthCalledWith(2, output);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["untouched", "opened", "reclosed"] as const)(
  "preserves %s reasoning when thinking ends",
  async (choice) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    function messages(streaming: boolean): TranscriptMessage[] {
      return [
        {
          id: "a",
          role: "assistant",
          parts: [{ id: "a:0", type: "thinking", text: "Plan", streaming }],
        },
      ];
    }
    await act(async () => root.render(<Transcript messages={messages(true)} />));
    const before = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Thinking"),
    );
    expect(before?.getAttribute("aria-expanded")).toBe("false");
    if (choice !== "untouched") await act(async () => before?.click());
    if (choice === "reclosed") await act(async () => before?.click());
    await act(async () => root.render(<Transcript messages={messages(false)} />));
    const after = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Reasoning"),
    );
    expect(after?.getAttribute("aria-expanded")).toBe(choice === "opened" ? "true" : "false");
    await act(async () => root.unmount());
    container.remove();
  },
);

it.each([true, false])("uses Pi reasoning visibility when hide is %s", async (hidden) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const messages = (streaming: boolean): TranscriptMessage[] => [
    {
      id: "a",
      role: "assistant",
      parts: [
        { id: "old", type: "thinking", text: "Old", streaming: false },
        { id: "current", type: "thinking", text: "Current", streaming },
      ],
    },
  ];
  try {
    await act(async () =>
      root.render(<Transcript messages={messages(true)} hideThinkingBlock={hidden} />),
    );
    const group = container.querySelector<HTMLButtonElement>("[data-activity-trigger]")!;
    expect(group.getAttribute("aria-expanded")).toBe("false");
    await act(async () => group.click());
    const old = container.querySelector<HTMLButtonElement>('[data-reasoning-trigger="old"]')!;
    const current = container.querySelector<HTMLButtonElement>(
      '[data-reasoning-trigger="current"]',
    )!;
    expect(old.getAttribute("aria-expanded")).toBe(String(!hidden));
    expect(current.getAttribute("aria-expanded")).toBe(String(!hidden));
    await act(async () => current.click());
    await act(async () =>
      root.render(<Transcript messages={messages(false)} hideThinkingBlock={hidden} />),
    );
    expect(current.getAttribute("aria-expanded")).toBe(String(hidden));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])("preserves early manual choice: %s", async (touched) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const messages: TranscriptMessage[] = [
    {
      id: "a",
      role: "assistant",
      parts: [{ id: "reason", type: "thinking", text: "Plan", streaming: true }],
    },
  ];
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-reasoning-trigger="reason"]',
    )!;
    if (touched) await act(async () => trigger.click());
    await act(async () =>
      root.render(<Transcript messages={messages} hideThinkingBlock={!touched} />),
    );
    expect(trigger.getAttribute("aria-expanded")).toBe(String(touched));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports clipboard failures instead of claiming the message was copied", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <Transcript
        messages={[
          {
            id: "a",
            role: "assistant",
            parts: [{ id: "a:0", type: "text", text: "Answer", streaming: false }],
          },
        ]}
      />,
    ),
  );
  const copy = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Copy assistant message",
  );
  if (!copy) throw new Error("Copy button not found");
  await act(async () => copy.click());
  expect(container.textContent).toContain("Cannot copy message: Denied");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith("Cannot copy message: Denied", "error");
  expect(toastForeground).not.toHaveBeenCalledWith("Message copied.", "success");
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
