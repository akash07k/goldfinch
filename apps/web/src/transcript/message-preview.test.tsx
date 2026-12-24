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

it("announces Markdown structure without its formatting or link destination", async () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const text =
    "### Results\n\n- **Ready** with [details](https://example.com/private)\n\nInline `x < 2`.\n\n```js\nrun(a + b)\n```";
  const item: TranscriptMessage = {
    id: "markdown",
    role: "assistant",
    parts: [{ id: "part", type: "text", text, streaming: false }],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewMode: "full" }} />),
    );
    await act(async () => press(container, "1"));
    const announcement = vi.mocked(announceForeground).mock.lastCall?.[0] ?? "";
    expect(announcement).toContain("Heading level 3. Results");
    expect(announcement).toContain("List item. Ready with Link. details");
    expect(announcement).toContain("Inline code. x < 2");
    expect(announcement).toContain("Code block. run(a + b)");
    expect(announcement).not.toMatch(/###|\*\*|```|https:\/\/example\.com/);
    await act(async () => press(container, "1"));
    for (let index = 0; index < 5; index++) {
      await act(async () => vi.advanceTimersByTimeAsync(25));
    }
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("markdown");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it("limits spoken words while keeping incomplete streamed content understandable", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const item: TranscriptMessage = {
    id: "stream",
    role: "assistant",
    parts: [{ id: "part", type: "text", text: "### Results\n\n**Still working", streaming: true }],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewWordLimit: 4 }} />),
    );
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, 6 words. Heading level 3. Results. 2 words remaining.",
    );
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewMode: "full" }} />),
    );
    await act(async () => press(container, "2"));
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant. Heading level 3. Results. Still working.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("uses the singular for one remaining preview word", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const item: TranscriptMessage = {
    id: "singular",
    role: "assistant",
    parts: [{ id: "part", type: "text", text: "one two three four", streaming: false }],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewWordLimit: 3 }} />),
    );
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, 4 words. one two three, 1 word remaining.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps shell commands literal in message previews", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const item: TranscriptMessage = {
    id: "shell",
    role: "shell",
    parts: [
      {
        id: "command",
        type: "shell",
        command: "echo **/*.ts",
        output: "",
        cancelled: false,
        truncated: false,
        excludeFromContext: false,
      },
    ],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewMode: "full" }} />),
    );
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith("Shell. echo **/*.ts.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
