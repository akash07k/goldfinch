// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import type { HandoffResult } from "contracts";
import { HandoffReviewDialog, HandoffSetupDialog, type HandoffOptions } from "./handoff-dialogs";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("requires explicit models when the source model is unavailable and explains writer risks", async () => {
  const options: HandoffOptions = {
    writer: "fresh",
    same: false,
    instructions: "",
    writerIndex: -1,
    continuationIndex: -1,
    thinking: "off",
    catalog: [{ provider: "p", id: "m", name: "Model" }],
  };
  const change = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <HandoffSetupDialog
          value={options}
          initialInstructions=""
          onChange={change}
          onClose={() => {}}
          onStart={() => {}}
          onRetry={() => {}}
        />,
      ),
    );
    const generate = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Generate handoff",
    );
    expect(unavailable(generate)).toBe(true);
    expect(document.body.textContent).toContain("tool effects remain in the source");
    expect(document.body.textContent).toContain("Cancellation is best-effort");
    const same = document.querySelector<HTMLInputElement>("#handoff-same");
    if (!same) throw new Error("Missing keep-source option");
    await act(async () => same.click());
    expect(change).toHaveBeenCalledWith({ same: true });
    const select = document.querySelector<HTMLSelectElement>("#handoff-writer-model");
    if (!select) throw new Error("Missing writer model selector");
    await act(async () => {
      select.value = "0";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith({ writerIndex: 0 });
    select.focus();
    await act(async () =>
      root.render(
        <HandoffSetupDialog
          value={{ ...options, writerIndex: 0, continuationIndex: 0 }}
          initialInstructions=""
          onChange={change}
          onClose={() => {}}
          onStart={() => {}}
          onRetry={() => {}}
        />,
      ),
    );
    expect(unavailable(generate)).toBe(false);
    expect(document.activeElement).toBe(select);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

function edit(input: HTMLTextAreaElement, value: string) {
  Reflect.set(HTMLTextAreaElement.prototype, "value", value, input);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("confirms before discarding edited setup instructions and restores focus", async () => {
  const close = vi.fn();
  function Setup() {
    const [value, setValue] = useState<HandoffOptions>({
      instructions: "Initial",
      same: true,
      writer: "live",
      writerIndex: -1,
      continuationIndex: -1,
      thinking: "off",
    });
    return (
      <HandoffSetupDialog
        value={value}
        initialInstructions="Initial"
        onChange={(patch) => setValue((current) => ({ ...current, ...patch }))}
        onClose={close}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Setup />));
    await vi.waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Hand off conversation"),
    );
    const input = document.querySelector<HTMLTextAreaElement>("#handoff-instructions")!;
    await act(async () => edit(input, "Edited"));
    const cancel = button("Cancel");
    cancel.focus();
    await act(async () => cancel.click());
    expect(document.activeElement?.textContent).toBe("Discard edited handoff instructions?");
    expect(close).not.toHaveBeenCalled();
    await act(async () => button("Keep editing").click());
    expect(input.value).toBe("Edited");
    expect(document.activeElement).toBe(cancel);
    input.focus();
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(document.activeElement?.textContent).toBe("Discard edited handoff instructions?");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(input.value).toBe("Edited");
    expect(document.activeElement).toBe(input);
    expect(close).not.toHaveBeenCalled();
    await act(async () => cancel.click());
    await act(async () => button("Discard").click());
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("retains a review prompt when discard is canceled or the dialog closes", async () => {
  const discard = vi.fn();
  const close = vi.fn();
  const result = {
    sessionId: "source",
    prompt: "Generated",
    truncated: false,
    sourceSelection: { provider: "p", id: "m", thinkingLevel: "off" as const },
  };
  function Review() {
    const [current, setCurrent] = useState<HandoffResult>(result);
    const [open, setOpen] = useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)}>Reopen</button>
        <HandoffReviewDialog
          open={open}
          result={current}
          continuation={result.sourceSelection}
          catalog={[]}
          destinationCreated
          onChange={setCurrent}
          onClose={() => {
            close();
            setOpen(false);
          }}
          onRetry={() => {}}
          onDiscard={discard}
        />
      </>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Review />));
    await vi.waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Review handoff prompt"),
    );
    const input = document.querySelector<HTMLTextAreaElement>("#handoff-prompt")!;
    await act(async () => edit(input, "Edited prompt"));
    const trigger = button("Discard prompt");
    trigger.focus();
    await act(async () => trigger.click());
    expect(document.activeElement?.textContent).toBe("Discard the handoff prompt?");
    await act(async () => button("Keep editing").click());
    expect(input.value).toBe("Edited prompt");
    expect(document.activeElement).toBe(trigger);
    expect(discard).not.toHaveBeenCalled();
    await act(async () => button("Close").click());
    await act(async () => button("Reopen").click());
    expect(document.querySelector<HTMLTextAreaElement>("#handoff-prompt")?.value).toBe(
      "Edited prompt",
    );
    await act(async () => button("Discard prompt").click());
    await act(async () => button("Discard").click());
    expect(discard).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a failed prompt editable and prevents retry with an unavailable model", async () => {
  const result = {
    sessionId: "source",
    prompt: "Retained",
    truncated: true,
    sourceSelection: { provider: "p", id: "old", thinkingLevel: "off" as const },
  };
  const change = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <HandoffReviewDialog
          open
          result={result}
          continuation={result.sourceSelection}
          catalog={[{ provider: "p", id: "new", name: "New" }]}
          error="Save failed."
          destinationCreated={false}
          onChange={change}
          onClose={() => {}}
          onRetry={() => {}}
          onDiscard={() => {}}
        />,
      ),
    );
    const retry = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry session creation",
    );
    expect(unavailable(retry)).toBe(true);
    expect(document.body.textContent).toContain("Save failed.");
    expect(document.body.textContent).toContain("transcript was truncated");
    const select = document.querySelector<HTMLSelectElement>("#handoff-retry-model");
    if (!select) throw new Error("Missing continuation model selector");
    await act(async () => {
      select.value = "0";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith(result, { provider: "p", id: "new", thinkingLevel: "off" });
    const prompt = document.querySelector<HTMLTextAreaElement>("#handoff-prompt");
    if (!prompt) throw new Error("Missing handoff prompt");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        prompt,
        "Edited",
      );
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith({ ...result, prompt: "Edited" }, result.sourceSelection);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
