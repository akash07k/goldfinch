// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../feedback/foreground-announcement";
import { Transcript } from "./transcript";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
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

it("runs message shortcuts from checkboxes and dropdowns, but not text fields", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const checkbox = document.body.appendChild(document.createElement("input"));
  checkbox.type = "checkbox";
  const select = document.body.appendChild(document.createElement("select"));
  const field = document.body.appendChild(document.createElement("input"));
  const root = createRoot(container);
  const press = (target: HTMLElement) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "1",
        code: "Digit1",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  try {
    await act(async () => root.render(<Transcript messages={[]} />));
    await act(async () => press(field));
    expect(announceForeground).not.toHaveBeenCalled();
    for (const control of [checkbox, select]) {
      vi.mocked(announceForeground).mockClear();
      await act(async () => press(control));
      expect(announceForeground).toHaveBeenLastCalledWith("No message in that slot.");
    }
  } finally {
    await act(async () => root.unmount());
    for (const element of [container, checkbox, select, field]) element.remove();
  }
});
