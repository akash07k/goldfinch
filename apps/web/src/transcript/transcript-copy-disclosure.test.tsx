// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";
import { transcriptMessages } from "./data/transcript-messages";
import { toastForeground } from "../feedback/foreground-toast";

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

it.each(["", "partial output", `${"x".repeat(12000)}tail`])(
  "includes the truncation notice when copying shell output or the shell message",
  async (output) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const container = document.body.appendChild(document.createElement("div"));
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
                    truncated: true,
                    fullOutputPath: "output.txt",
                    fullOutputError: "disk full",
                    excludeFromContext: false,
                  },
                ],
              },
            ]}
          />,
        ),
      );
      const notice = "Output truncated. Full output: output.txt Cannot save full output: disk full";
      if (output) {
        const copyOutput = container.querySelector<HTMLButtonElement>(
          '[aria-label="Copy truncated shell output in shell message 1, part 1"]',
        )!;
        await act(async () => copyOutput.click());
        expect(writeText).toHaveBeenLastCalledWith(`${output}\n${notice}`);
      }
      const copyMessage = container.querySelector<HTMLButtonElement>(
        '[aria-label="Copy shell message 1"]',
      )!;
      await act(async () => copyMessage.click());
      expect(writeText).toHaveBeenLastCalledWith(
        ["echo", output, notice].filter(Boolean).join("\n"),
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);

it("discloses omitted activity when copying response text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      {
        id: "answer",
        entry: {
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Reasoning" },
              { type: "text", text: "Answer" },
              { type: "toolCall", id: "call", name: "read", arguments: {} },
            ],
          },
        },
      },
    ],
  });
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    expect(container.textContent).toContain(
      "Reasoning and tool activity, including recorded questions, are not copied.",
    );
    const copy = container.querySelector<HTMLButtonElement>(
      '[aria-label="Copy response text 1, assistant message 1, excludes reasoning and tool activity"]',
    )!;
    await act(async () => copy.click());
    expect(writeText).toHaveBeenLastCalledWith("Answer");
    expect(toastForeground).toHaveBeenLastCalledWith("Response text copied.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
