// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ComposerAttachments } from "./composer-attachments";
import { useComposerAttachments } from "./use-composer-attachments";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("distinguishes colliding files and pasted images in their display and remove controls", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Harness() {
    const active = useRef(true);
    const editor = useRef<HTMLTextAreaElement>(null);
    const attachments = useComposerAttachments({ cwd: "C:\\project", active, onChange: () => {} });
    return (
      <>
        <button
          onClick={() =>
            attachments.add([
              {
                label: "notes.txt",
                size: 1,
                attachment: { type: "file", path: "C:\\a\\notes.txt" },
              },
              {
                label: "notes.txt",
                size: 1,
                attachment: { type: "file", path: "C:\\b\\notes.txt" },
              },
              {
                label: "notes.txt",
                size: 1,
                attachment: { type: "file", path: "C:\\a\\notes.txt" },
              },
              {
                label: "picture.png",
                size: 1,
                attachment: { type: "file", path: "C:\\a\\picture.png" },
              },
              {
                label: "picture.png",
                size: 1,
                attachment: { type: "image", mimeType: "image/png", data: "YWJj" },
              },
              {
                label: "picture.png",
                size: 1,
                attachment: { type: "image", mimeType: "image/png", data: "ZGVm" },
              },
              {
                label: "single.txt",
                size: 1,
                attachment: { type: "file", path: "C:\\a\\single.txt" },
              },
            ])
          }
        >
          Add fixtures
        </button>
        <ComposerAttachments
          attachments={attachments}
          disabled={false}
          onPick={() => {}}
          editor={editor}
        />
      </>
    );
  }
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => container.querySelector("button")!.click());
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('[aria-label^="Remove "]')];
    const labels = buttons.map((button) => button.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Remove C:\\a\\notes.txt (1)",
      "Remove C:\\b\\notes.txt",
      "Remove C:\\a\\notes.txt (2)",
      "Remove C:\\a\\picture.png",
      "Remove picture.png (pasted image) (1)",
      "Remove picture.png (pasted image) (2)",
      "Remove single.txt",
    ]);
    expect(container.textContent).toContain("C:\\b\\notes.txt");
    const nextItem = buttons[2].closest("li");
    await act(async () => buttons[1].click());
    expect(container.textContent).not.toContain("C:\\b\\notes.txt");
    expect(document.activeElement).toBe(nextItem);
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('[aria-label^="Remove "]')].filter(
        (button) => button.getAttribute("aria-label")?.startsWith("Remove C:\\a\\notes.txt"),
      ),
    ).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
