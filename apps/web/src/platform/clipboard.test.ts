// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { registerCopyRecovery, writeClipboardText } from "./clipboard";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "execCommand");
});

it("uses the clipboard API and does not report success when it rejects", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  expect(await writeClipboardText("hello")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("hello");
  writeText.mockRejectedValueOnce(new Error("Denied"));
  await expect(writeClipboardText("hello")).rejects.toThrow("Denied");
});

it("copies over HTTP using the user-initiated fallback and restores focus and selection", async () => {
  vi.stubGlobal("navigator", {});
  const editor = document.createElement("textarea");
  editor.value = "draft";
  document.body.append(editor);
  editor.focus();
  editor.setSelectionRange(1, 3);
  const copy = vi.fn(() => {
    const active = document.activeElement;
    expect(active).toBeInstanceOf(HTMLTextAreaElement);
    expect((active as HTMLTextAreaElement).value).toBe("message");
    expect((active as HTMLTextAreaElement).selectionStart).toBe(0);
    expect((active as HTMLTextAreaElement).selectionEnd).toBe(7);
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  try {
    expect(await writeClipboardText("message")).toBe(true);
    expect(copy).toHaveBeenCalledWith("copy");
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([1, 3]);
    expect(document.querySelectorAll("textarea")).toHaveLength(1);
  } finally {
    editor.remove();
  }
});

it("offers manual recovery without claiming a successful copy", async () => {
  vi.stubGlobal("navigator", {});
  Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
  const show = vi.fn().mockReturnValue(true);
  const unsubscribe = registerCopyRecovery(show);
  try {
    expect(await writeClipboardText("message")).toBe(false);
    expect(show).toHaveBeenCalledWith("message");
  } finally {
    unsubscribe();
  }
  await expect(writeClipboardText("message")).rejects.toThrow("Clipboard");
});
