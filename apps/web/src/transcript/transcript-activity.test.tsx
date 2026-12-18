// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { Transcript } from "./transcript";
import type { TranscriptMessage } from "./data/transcript-messages";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const thinking = (id: string) =>
  ({ id, type: "thinking", text: `Reason ${id}`, streaming: false }) as const;
const tool = (id: string, outcome: "running" | "success" | "error") =>
  ({ id, type: "tool", callId: id, name: id, arguments: {}, outcome }) as const;

function message(parts: TranscriptMessage["parts"]): TranscriptMessage[] {
  return [{ id: "assistant", role: "assistant", parts }];
}

it("groups activity around text and recorded questions, retaining tool status", async () => {
  const question = {
    id: "question",
    type: "tool",
    callId: "question",
    name: "ask_user",
    arguments: { message: "Choose", fields: [{ key: "confirm", kind: "boolean", title: "Yes?" }] },
    outcome: "success",
    result: JSON.stringify({
      requestId: "request",
      toolCallId: "question",
      response: { outcome: "answered", answers: { confirm: { kind: "value", value: true } } },
    }),
  } as const;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Transcript
          messages={message([
            thinking("first"),
            tool("fetch", "running"),
            tool("fetch-error", "error"),
            { id: "text", type: "text", text: "Visible answer", streaming: false },
            tool("failed", "error"),
            thinking("second"),
            question,
            tool("single", "success"),
          ])}
        />,
      ),
    );
    const groups = [...container.querySelectorAll<HTMLButtonElement>("[data-activity-trigger]")];
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
    expect(groups[0]?.textContent).toContain("Running");
    expect(groups[0]?.textContent).toContain("Failed");
    expect(groups[1]?.textContent).toContain("Failed");
    expect(container.textContent).toContain("Visible answer");
    expect(container.querySelector('[aria-label="Recorded questions: Choose"]')).not.toBeNull();
    expect(container.querySelector('[aria-label^="Completed: single"]')).not.toBeNull();
    await act(async () => groups[0]?.click());
    const first = container.querySelector('[data-reasoning-trigger="first"]');
    const fetch = container.querySelector('[aria-label^="Running: fetch"]');
    expect(first?.compareDocumentPosition(fetch!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["opened", "focused", "untouched"] as const)(
  "preserves a %s singleton when another activity entry streams in",
  async (interaction) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Transcript messages={message([thinking("one")])} />));
      const first = container.querySelector<HTMLButtonElement>('[data-reasoning-trigger="one"]')!;
      if (interaction === "opened") await act(async () => first.click());
      if (interaction === "focused") await act(async () => first.focus());
      await act(async () =>
        root.render(<Transcript messages={message([thinking("one"), tool("two", "running")])} />),
      );
      const group = container.querySelector<HTMLButtonElement>("[data-activity-trigger]")!;
      expect(group.getAttribute("aria-expanded")).toBe(String(interaction !== "untouched"));
      expect(container.querySelector('[data-reasoning-trigger="one"]')).toBe(first);
      if (interaction === "focused") expect(document.activeElement).toBe(first);
      expect(first.getAttribute("aria-expanded")).toBe(String(interaction === "opened"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("retains a group's and its children's choices during later stream updates", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<Transcript messages={message([thinking("one"), tool("two", "running")])} />),
    );
    const group = container.querySelector<HTMLButtonElement>("[data-activity-trigger]")!;
    await act(async () => group.click());
    const first = container.querySelector<HTMLButtonElement>('[data-reasoning-trigger="one"]')!;
    await act(async () => first.click());
    await act(async () =>
      root.render(
        <Transcript
          messages={message([thinking("one"), tool("two", "success"), thinking("three")])}
        />,
      ),
    );
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(first.getAttribute("aria-expanded")).toBe("true");
    await act(async () => group.click());
    await act(async () => group.click());
    expect(first.getAttribute("aria-expanded")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("preserves activity choices and focus when a completed question splits a group", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const question = {
    id: "question",
    type: "tool",
    callId: "question",
    name: "ask_user",
    arguments: { message: "Choose", fields: [{ key: "confirm", kind: "boolean", title: "Yes?" }] },
    outcome: "running",
  } as const;
  const parts: TranscriptMessage["parts"] = [
    thinking("one"),
    question,
    tool("read", "success"),
    thinking("two"),
  ];
  try {
    await act(async () => root.render(<Transcript messages={message(parts)} />));
    const group = container.querySelector<HTMLButtonElement>("[data-activity-trigger]")!;
    await act(async () => group.click());
    const read = container.querySelector<HTMLButtonElement>('[aria-label^="Completed: read"]')!;
    await act(async () => {
      read.click();
      read.focus();
    });
    const answered = {
      ...question,
      outcome: "success" as const,
      result: JSON.stringify({
        requestId: "request",
        toolCallId: "question",
        response: { outcome: "answered", answers: { confirm: { kind: "value", value: true } } },
      }),
    };
    await act(async () =>
      root.render(<Transcript messages={message([parts[0]!, answered, parts[2]!, parts[3]!])} />),
    );
    const after = container.querySelector<HTMLButtonElement>('[aria-label^="Completed: read"]')!;
    expect(container.querySelector('[aria-label="Recorded questions: Choose"]')).not.toBeNull();
    expect(container.querySelector("[data-activity-trigger]")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(after.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(after);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
