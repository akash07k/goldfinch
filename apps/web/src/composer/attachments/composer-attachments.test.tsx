// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import {
  abcDigest,
  attachmentFile,
  button,
  click,
  clipboardFile,
  container,
  paste,
  render,
  selection,
  selectHistory,
} from "./composer-attachments.fixture";
import { navigateSessionHistory, sendConversation } from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import {
  chooseAttachments,
  clipboardFiles,
  type AttachmentFile,
  type ClipboardFile,
} from "../../platform/platform";
import { formatAttachmentSize } from "./attachment-size";
import { installQuitDraftBridge } from "../../platform/quit-draft";

it("formats attachment sizes without hiding empty or small files", () => {
  expect(
    [0, 1, 1024, 54 * 1024, 1024 ** 2, 1.5 * 1024 ** 3, null].map(formatAttachmentSize),
  ).toEqual(["0 B", "1 B", "1 KB", "54 KB", "1 MB", "1.5 GB", "size unavailable"]);
});

it("retains a picked file when its size is unavailable", async () => {
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\missing.txt", size: null, sizeError: "Access denied" },
  ]);
  await render();
  const attach = button("Attach files");
  expect(attach.getAttribute("aria-keyshortcuts")).toBe("Control+U");
  attach.focus();
  await act(async () =>
    attach.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", altKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(chooseAttachments).not.toHaveBeenCalled();
  await click("Attach files");
  expect(container?.textContent).toContain("missing.txt (size unavailable)");
  expect(container?.textContent).toContain("Access denied");
  await click("Send");
  expect(sendConversation).toHaveBeenCalledWith(
    expect.objectContaining({ attachments: [{ type: "file", path: "C:\\project\\missing.txt" }] }),
  );
});

it.each(["reload", "scoped-models"])(
  "keeps attachments when %s fails or succeeds",
  async (command) => {
    const control = vi
      .fn()
      .mockRejectedValueOnce(new Error("Busy"))
      .mockResolvedValueOnce(undefined);
    await render(true, control);
    await click("Attach files");
    const editor = container?.querySelector("textarea");
    if (!editor) throw new Error("Missing editor");
    const submit = async () =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          editor,
          `/${command}`,
        );
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await submit();
    expect(editor.value).toBe(`/${command}`);
    expect(container?.textContent).toContain("one.txt");
    await submit();
    expect(editor.value).toBe("");
    expect(container?.textContent).toContain("one.txt");
    expect(control).toHaveBeenCalledTimes(2);
    expect(sendConversation).not.toHaveBeenCalled();
  },
);

it("keeps attachments when starting a fresh session", async () => {
  const control = vi.fn().mockReturnValue(true);
  await render(true, control);
  await click("Attach files");
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "/fresh",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(editor.value).toBe("");
  expect(container?.textContent).toContain("one.txt");
  expect(control).toHaveBeenCalledWith("session", "fresh", undefined, expect.any(Function));
  expect(sendConversation).not.toHaveBeenCalled();
});

it("focuses the next attachment, the previous one, then the attach button after removal", async () => {
  vi.mocked(chooseAttachments).mockResolvedValue([
    attachmentFile("C:\\project\\one.txt"),
    attachmentFile("C:\\project\\two.txt"),
    attachmentFile("C:\\project\\three.txt"),
  ]);
  await render();
  await click("Attach files");
  const remove = async (name: string) => {
    const control = document.querySelector<HTMLButtonElement>(`[aria-label="Remove ${name}"]`);
    if (!control) throw new Error(`Missing remove action: ${name}`);
    control.focus();
    await act(async () => control.click());
  };
  await remove("two.txt");
  const last = document.querySelector('[aria-label="Remove three.txt"]')?.closest("li");
  expect(last?.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(last);
  expect(announceForeground).toHaveBeenLastCalledWith("Removed two.txt. 2 attachments.");
  await remove("three.txt");
  expect(document.activeElement).toBe(
    document.querySelector('[aria-label="Remove one.txt"]')?.closest("li"),
  );
  await remove("one.txt");
  expect(document.activeElement).toBe(button("Attach files"));
  expect(announceForeground).toHaveBeenLastCalledWith("Removed one.txt. 0 attachments.");
});

it("focuses the editor when the last attachment is removed while adding another", async () => {
  let finish!: (paths: ClipboardFile[]) => void;
  vi.mocked(clipboardFiles).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await click("Attach files");
  await act(async () => paste([]));
  const control = document.querySelector<HTMLButtonElement>('[aria-label="Remove one.txt"]');
  if (!control) throw new Error("Missing remove action");
  control.focus();
  await act(async () => control.click());
  expect(document.activeElement).toBe(container?.querySelector("textarea"));
  await act(async () => finish([]));
});

it("says why Ctrl+U does nothing while attachments are pending", async () => {
  let finish!: (value: AttachmentFile[]) => void;
  vi.mocked(chooseAttachments).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  const pressCtrlU = () =>
    act(async () =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "u", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
  await pressCtrlU();
  await pressCtrlU();
  expect(chooseAttachments).toHaveBeenCalledOnce();
  expect(announceForeground).toHaveBeenLastCalledWith("Wait for attachments to finish.");
  await act(async () => finish([]));
});

it("offers Ctrl+U, names removal, and sends an attachment-only follow-up", async () => {
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  const shortcut = new KeyboardEvent("keydown", {
    key: "u",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => editor.dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(true);
  expect(document.querySelector('[aria-label="Remove one.txt"]')).toBeTruthy();
  expect(container?.textContent).toContain("one.txt (54 KB)");
  expect(announceForeground).toHaveBeenCalledWith("Attached one.txt. 1 attachment.");
  await click("Follow-up");
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "",
    mode: "followUp",
    attachments: [{ type: "file", path: "C:\\project\\one.txt" }],
  });
  expect(container?.textContent).not.toContain("one.txt");
});

it("retains attachments on failure and removes only accepted items after a later send", async () => {
  vi.mocked(sendConversation).mockRejectedValueOnce(new Error("Cannot read attachment"));
  await render();
  await click("Attach files");
  await click("Send");
  expect(container?.textContent).toContain("one.txt");
  expect(container?.textContent).toContain("Cannot read attachment");
  await click("I reviewed the conversation");
  let finish!: () => void;
  vi.mocked(sendConversation).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await click("Send");
  vi.mocked(chooseAttachments).mockResolvedValue([attachmentFile("C:\\project\\two.txt")]);
  await click("Attach files");
  await act(async () => finish());
  expect(container?.textContent).not.toContain("one.txt");
  expect(container?.textContent).toContain("two.txt");
  const remove = document.querySelector<HTMLButtonElement>('[aria-label="Remove two.txt"]');
  if (!remove) throw new Error("Missing remove action");
  await act(async () => remove.click());
  expect(announceForeground).toHaveBeenLastCalledWith("Removed two.txt. 0 attachments.");
});

it("retains text and attachments when image blocking rejects a submission", async () => {
  vi.mocked(chooseAttachments).mockResolvedValue([attachmentFile("C:\\project\\image.png")]);
  vi.mocked(sendConversation).mockRejectedValueOnce(
    new Error("Image attachments are blocked by Pi settings."),
  );
  await render();
  await click("Attach files");
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "keep this draft",
    );
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
  await click("Send");
  expect(editor.value).toBe("keep this draft");
  expect(container?.textContent).toContain("image.png");
  expect(container?.textContent).toContain("Image attachments are blocked");
});

it("confirms before replacing an attachment-only draft with history", async () => {
  await render();
  await click("Attach files");
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "/tree",
    );
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
  await click("Send");
  await selectHistory("question");
  expect(document.body.textContent).toContain("These unsent attachments will be discarded:");
  expect(document.body.textContent).toContain("one.txt");
  await click("Cancel");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("one.txt");
  await selectHistory("question");
  await click("Replace text");
  expect(editor.value).toBe("Old text");
  expect(container?.textContent).not.toContain("one.txt");
});

it("identifies attachment-only drafts before Alt+Up replaces them", async () => {
  await render();
  await click("Attach files");
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  editor.focus();
  await act(async () =>
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }),
    ),
  );
  expect(document.body.textContent).toContain("These unsent attachments will be discarded:");
  expect(document.body.textContent).toContain("one.txt");
  await click("Cancel");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("one.txt");
});

it("waits for a picker during Quit and retains its attachment when Quit is canceled", async () => {
  let finish!: (paths: AttachmentFile[]) => void;
  vi.mocked(chooseAttachments).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await render();
    await click("Attach files");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    expect(reply).not.toHaveBeenCalled();
    await act(async () => finish([attachmentFile("C:\\project\\one.txt")]));
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("quit", null, [
        { cwd: selection.cwd, sessionFile: selection.sessionFile, count: 1 },
      ]),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    expect(container?.textContent).toContain("one.txt");
  } finally {
    dispose();
  }
});

it("keeps normal text paste and attaches an image and Explorer files", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([clipboardFile("C:\\project\\notes.txt")]);
  await render();
  const image = new File(["image bytes"], "picture.png", { type: "image/png" });
  let event!: Event;
  await act(async () => {
    event = paste([image], "pasted text");
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith(
        expect.stringContaining("Added 2 attachments. 2 attachments total."),
      ),
    );
  });
  expect(event.defaultPrevented).toBe(false);
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "pasted text",
    );
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[aria-label="Remove picture.png"]')).toBeTruthy(),
  );
  expect(document.querySelector('[aria-label="Remove notes.txt"]')).toBeTruthy();
  expect(container?.textContent).toContain("notes.txt (54 KB)");
  expect(container?.textContent).toContain("picture.png (11 B)");
  await click("Send");
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "pasted text",
    attachments: [
      { type: "file", path: "C:\\project\\notes.txt" },
      { type: "image", mimeType: "image/png", data: btoa("image bytes") },
    ],
  });
});

it("waits for clipboard files on Quit and keeps them in the original session", async () => {
  let finish!: (paths: ClipboardFile[]) => void;
  vi.mocked(clipboardFiles).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await render();
    await act(async () => {
      paste([]);
    });
    const editor = container?.querySelector("textarea");
    if (!editor) throw new Error("Missing editor");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "message",
      );
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(unavailable(button("Send"))).toBe(true);
    expect(sendConversation).not.toHaveBeenCalled();
    await render(false);
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "paste-quit" })),
    );
    expect(reply).not.toHaveBeenCalled();
    await act(async () => finish([clipboardFile("C:\\project\\notes.txt")]));
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("paste-quit", null, [
        { cwd: selection.cwd, sessionFile: selection.sessionFile, count: 1 },
      ]),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "paste-quit" })),
    );
    await render();
    expect(container?.textContent).toContain("notes.txt");
  } finally {
    dispose();
  }
});

it("keeps a different image with the same name as a native file", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([
    clipboardFile("C:\\project\\picture.png", abcDigest),
  ]);
  await render();
  await act(async () => {
    paste([new File(["different bytes"], "picture.png", { type: "image/png" })]);
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith(
        expect.stringContaining("Added 2 attachments. 2 attachments total."),
      ),
    );
  });
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[aria-label^="Remove "]')).toHaveLength(2),
  );
  expect(container?.textContent).toContain(
    "Some file paths could not be matched to the pasted content. The clipboard may have changed",
  );
  expect(container?.textContent).not.toContain("Cannot compare");
});

it("attaches an Explorer image once when both formats contain the same bytes", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([
    clipboardFile("C:\\project\\picture.png", abcDigest),
  ]);
  await render();
  await act(async () => {
    paste([new File(["abc"], "picture.png", { type: "image/png" })]);
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith("Attached picture.png. 1 attachment."),
    );
  });
  expect(document.querySelectorAll('[aria-label="Remove picture.png"]')).toHaveLength(1);
  await click("Send");
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "",
    attachments: [{ type: "file", path: "C:\\project\\picture.png" }],
  });
});

it("matches each native path only once", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([
    clipboardFile("C:\\project\\picture.png", abcDigest),
  ]);
  await render();
  await act(async () => {
    paste([
      new File(["abc"], "picture.png", { type: "image/png" }),
      new File(["abc"], "picture.png", { type: "image/png" }),
    ]);
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith("Added 2 attachments. 2 attachments total."),
    );
  });
  expect(document.querySelectorAll('[aria-label^="Remove "]')).toHaveLength(2);
});

it("reports an unavailable image comparison and preserves both candidates", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([
    { ...clipboardFile("C:\\project\\picture.png"), comparisonError: "Access denied" },
  ]);
  await render();
  await act(async () => {
    paste([new File(["abc"], "picture.png", { type: "image/png" })]);
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith(
        expect.stringContaining("Review attachment warnings."),
      ),
    );
  });
  expect(document.querySelectorAll('[aria-label^="Remove "]')).toHaveLength(2);
  expect(container?.textContent).toContain("Access denied");
});

it("leaves plain text paste to the browser without reading native file paths", async () => {
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [], types: ["text/plain"] } });
  await act(async () => editor.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(clipboardFiles).not.toHaveBeenCalled();
});

it("pastes only the text when its rendered picture accompanies it", async () => {
  await render();
  let event: Event | undefined;
  await act(async () => {
    event = paste([new File(["pixels"], "image.png", { type: "image/png" })], "A1\tB1");
  });
  expect(event?.defaultPrevented).toBe(false);
  expect(clipboardFiles).not.toHaveBeenCalled();
  expect(document.querySelectorAll('[aria-label^="Remove "]')).toHaveLength(0);
});

it("reports files that have no native path", async () => {
  await render();
  await act(async () => {
    paste([new File(["content"], "notes.txt", { type: "text/plain" })]);
  });
  await vi.waitFor(() =>
    expect(container?.textContent).toContain("Some pasted files have no accessible file path."),
  );
});

it("attaches a same-name native path without a routine matching warning", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([clipboardFile("C:\\project\\notes.txt")]);
  await render();
  await act(async () => {
    paste([new File(["content"], "notes.txt", { type: "text/plain" })]);
  });
  expect(container?.textContent).toContain("notes.txt (54 KB)");
  expect(announceForeground).toHaveBeenLastCalledWith("Attached notes.txt. 1 attachment.");
  expect(container?.textContent).not.toContain("verify they are the intended files");
});

it("keeps an unsupported image format as an Explorer file", async () => {
  vi.mocked(clipboardFiles).mockResolvedValue([clipboardFile("C:\\project\\diagram.svg")]);
  await render();
  await act(async () => {
    paste([new File(["<svg/>"], "diagram.svg", { type: "image/svg+xml" })]);
  });
  expect(document.querySelector('[aria-label="Remove diagram.svg"]')).toBeTruthy();
  expect(container?.textContent).not.toContain("Unsupported pasted image");
  await click("Send");
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "",
    attachments: [{ type: "file", path: "C:\\project\\diagram.svg" }],
  });
});

it("reports clipboard failures without discarding a pasted image", async () => {
  vi.mocked(clipboardFiles).mockRejectedValue(new Error("Clipboard unavailable"));
  await render();
  await act(async () => {
    paste([new File(["image"], "picture.png", { type: "image/png" })]);
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenCalledWith("Attached picture.png. 1 attachment."),
    );
  });
  await vi.waitFor(() => expect(container?.textContent).toContain("Clipboard unavailable"));
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  const message = "Cannot attach files: Clipboard unavailable";
  expect(toastForeground).toHaveBeenCalledWith(message, "error");
  expect(document.querySelector('[aria-label="Remove picture.png"]')).toBeTruthy();
});
