// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";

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
