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

it("keeps focus in the open dialog when the focused field is disabled by a disconnect", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Form connected />));
    container.querySelector("input")!.focus();
    await act(async () => root.render(<Form connected={false} />));
    expect(document.activeElement).toBe(container.querySelector('[role="dialog"]'));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
