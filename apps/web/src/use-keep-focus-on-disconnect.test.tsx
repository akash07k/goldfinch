// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { useKeepFocusOnDisconnect } from "./use-keep-focus-on-disconnect";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Form({ connected }: { connected: boolean }) {
  useKeepFocusOnDisconnect(connected);
  return (
    <div role="dialog" tabIndex={-1}>
      <input disabled={!connected} />
    </div>
  );
}

it("waits in the open dialog while the focused field is disabled, then returns to it", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Form connected />));
    const field = container.querySelector("input")!;
    field.focus();
    await act(async () => root.render(<Form connected={false} />));
    expect(document.activeElement).toBe(container.querySelector('[role="dialog"]'));
    await act(async () => root.render(<Form connected />));
    expect(document.activeElement).toBe(field);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
