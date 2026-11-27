// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { hasVisualLine } from "./composer-caret-lines";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("preserves native movement on wrapped rows and ambiguous wrap boundaries", () => {
  const editor = document.createElement("textarea");
  editor.style.lineHeight = "20px";
  editor.value = "hello world next";
  document.body.append(editor);
  const range = document.createRange();
  Object.defineProperty(range, "getBoundingClientRect", {
    value: () => {
      const offset = range.startOffset;
      const character = range.endOffset > offset ? offset : Math.max(0, offset - 1);
      return new DOMRect(0, character < 6 ? 0 : character < 12 ? 20 : 40, 0, 16);
    },
  });
  vi.spyOn(document, "createRange").mockReturnValue(range);

  editor.setSelectionRange(1, 1);
  expect(hasVisualLine(editor, "up")).toBe(false);
  expect(hasVisualLine(editor, "down")).toBe(true);
  editor.setSelectionRange(7, 7);
  expect(hasVisualLine(editor, "up")).toBe(true);
  expect(hasVisualLine(editor, "down")).toBe(true);
  editor.setSelectionRange(13, 13);
  expect(hasVisualLine(editor, "up")).toBe(true);
  expect(hasVisualLine(editor, "down")).toBe(false);
  editor.setSelectionRange(12, 12);
  expect(hasVisualLine(editor, "up")).toBe(true);
  expect(hasVisualLine(editor, "down")).toBe(true);
});
