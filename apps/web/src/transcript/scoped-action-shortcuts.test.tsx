// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Transcript } from "./transcript";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("prefers an eligible focused action over Alt+C editor focus", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  const section = document.createElement("section");
  section.setAttribute("data-action-shortcuts", "");
  const cancel = document.createElement("button");
  cancel.setAttribute("aria-keyshortcuts", "Alt+C");
  const onCancel = vi.fn();
  cancel.addEventListener("click", onCancel);
  section.append(cancel);
  document.body.append(container, editor, section);
  const root = createRoot(container);
  const press = () =>
    cancel.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "c",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  try {
    await act(async () => root.render(<Transcript messages={[]} />));
    cancel.focus();
    await act(async () => press());
    expect(onCancel).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(cancel);
    cancel.disabled = true;
    await act(async () => press());
    expect(onCancel).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(editor);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
    section.remove();
  }
});
