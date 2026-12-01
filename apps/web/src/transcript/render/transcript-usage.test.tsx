// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { Transcript } from "../transcript";
import { transcriptMessages } from "../data/transcript-messages";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("shows usage in a named disclosure without adding a heading and supports Escape", async () => {
  const usage = {
    input: 20,
    output: 10,
    cacheRead: 2,
    cacheWrite: 3,
    cacheWrite1h: 1,
    reasoning: 4,
    totalTokens: 35,
    cost: {
      input: 0.1,
      output: 0.2,
      cacheRead: 0.01,
      cacheWrite: 0.02,
      total: 0.4,
      totalFromProvider: true,
    },
  };
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      { id: "user", entry: { type: "message", message: { role: "user", content: "Hi" } } },
      {
        id: "assistant",
        entry: {
          type: "message",
          message: {
            role: "assistant",
            content: [],
            provider: "example",
            model: "requested",
            responseModel: "served",
            thinkingLevel: "high",
            providerThinkingLevel: "extra",
            durationMs: 120,
            stopReason: "stop",
            rawStopReason: "end_turn",
            usage,
          },
        },
      },
      { id: "next", entry: { type: "message", message: { role: "assistant", content: [] } } },
    ],
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) => button.textContent === "Usage",
    );
    expect(buttons).toHaveLength(1);
    const trigger = buttons[0];
    if (!trigger) throw new Error("Missing Usage trigger");
    expect(trigger.closest("h1, h2, h3, h4, h5, h6, [role=heading]")).toBeNull();
    expect(trigger.getAttribute("aria-label")).toBe("Usage in assistant message 2");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await act(async () => trigger.click());
    const region = container.querySelector<HTMLElement>(
      '[role="region"][aria-label="Usage in assistant message 2"]',
    );
    if (!region) throw new Error("Missing Usage region");
    expect(region.getAttribute("aria-labelledby")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(region.id);
    expect(region.querySelector("ul")).not.toBeNull();
    expect(region.textContent).toContain(
      "Input tokens (excluding cache): 20 (partial; 1 of 2 requests)",
    );
    expect(region.textContent).toContain("Cache-read input tokens: 2");
    expect(region.textContent).toContain("Cache-write input tokens: 3");
    expect(region.textContent).toContain(
      "One-hour cache-write tokens (included in cache-write): 1",
    );
    expect(region.textContent).toContain("Reasoning tokens (included in output): 4");
    expect(region.textContent).toContain("Total tokens: 35");
    expect(region.textContent).toContain("provider-reported");
    expect(region.textContent).toContain("catalog estimates");
    expect(region.textContent).toContain("Requested model: requested");
    expect(region.textContent).toContain("Reported model: served");
    expect(region.textContent).toContain("Request duration: 120 ms");
    expect(region.textContent).toContain("Provider finish reason: end_turn");
    expect(region.textContent).toContain(
      "Separately reported tool and compaction usage is not included",
    );
    trigger.focus();
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", shiftKey: true, bubbles: true }),
      ),
    );
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
