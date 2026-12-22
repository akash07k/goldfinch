// @vitest-environment happy-dom
import { act, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { chooseAttachments, type AttachmentFile } from "../../platform/platform";
import { useComposerAttachments } from "./use-composer-attachments";

vi.mock("../../platform/platform", () => ({ chooseAttachments: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let attachment: ReturnType<typeof useComposerAttachments>;
const changed = vi.fn();

function Fixture({ active }: { active: boolean }) {
  const activeRef = useRef(active);
  const result = useComposerAttachments({
    cwd: "C:\\project",
    active: activeRef,
    onChange: changed,
  });
  useLayoutEffect(() => {
    activeRef.current = active;
    attachment = result;
  });
  return <div>{result.items.map((item) => item.label).join(", ")}</div>;
}

async function render(active = true) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => root?.render(<Fixture active={active} />));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
  vi.resetAllMocks();
});

it("adds and removes named items with counts and clears only sent items", async () => {
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\one.txt", size: 0, sizeError: null },
    { path: "C:\\two.png", size: 1, sizeError: null },
  ]);
  await render();
  await act(async () => {
    attachment.pick();
    await attachment.waitForPending();
  });
  expect(attachment.items.map((item) => item.label)).toEqual(["one.txt", "two.png"]);
  expect(announceForeground).toHaveBeenLastCalledWith("Added 2 attachments. 2 attachments total.");
  const first = attachment.items[0]!;
  await act(async () => attachment.remove(first.id));
  expect(announceForeground).toHaveBeenLastCalledWith("Removed one.txt. 1 attachment.");
  const sent = new Set(attachment.items.map((item) => item.id));
  await act(async () =>
    attachment.add([
      {
        label: "Pasted image",
        size: 5,
        attachment: { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
      },
    ]),
  );
  await act(async () => attachment.clear(sent));
  expect(attachment.items.map((item) => item.label)).toEqual(["Pasted image"]);
  expect(changed).toHaveBeenCalledTimes(4);
});

it("summarizes bulk additions and keeps warning details available", async () => {
  vi.mocked(chooseAttachments).mockResolvedValue(
    Array.from({ length: 20 }, (_, index) => ({
      path: `C:\\project\\${index}.txt`,
      size: index === 0 ? null : 1,
      sizeError: index === 0 ? "Access denied" : null,
    })),
  );
  await render();
  await act(async () => {
    attachment.pick();
    await attachment.waitForPending();
  });
  expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
    "Added 20 attachments. 20 attachments total. Review attachment warnings.",
  );
  expect(attachment.items).toHaveLength(20);
  expect(attachment.warning).toContain("Size unavailable for C:\\project\\0.txt: Access denied.");
});

it("keeps a pending picker with its originating session after a switch", async () => {
  let finish!: (paths: AttachmentFile[]) => void;
  vi.mocked(chooseAttachments).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await act(async () => attachment.pick());
  expect(attachment.picking).toBe(true);
  await render(false);
  await act(async () => {
    finish([{ path: "C:\\project\\notes.txt", size: 1, sizeError: null }]);
    await attachment.waitForPending();
  });
  expect(attachment.items.map((item) => item.label)).toEqual(["notes.txt"]);
  expect(toastForeground).toHaveBeenCalledWith(
    "Attached notes.txt. 1 attachment. Session: C:\\project",
    "info",
  );
});

it("reports picker errors without changing attachments", async () => {
  vi.mocked(chooseAttachments).mockRejectedValue(new Error("Picker unavailable"));
  await render();
  await act(async () => {
    attachment.pick();
    await attachment.waitForPending();
  });
  expect(attachment.error).toBe("Picker unavailable");
  expect(attachment.items).toEqual([]);
  expect(toastForeground).toHaveBeenCalledWith("Cannot attach files: Picker unavailable", "error");
  expect(announceForeground).not.toHaveBeenCalledWith("Cannot attach files: Picker unavailable");
});

it("identifies the originating session when a picker fails after a switch", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(chooseAttachments).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  await render();
  await act(async () => attachment.pick());
  await render(false);
  await act(async () => {
    reject(new Error("Picker unavailable"));
    await attachment.waitForPending();
  });
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Cannot attach files in C:\\project: Picker unavailable",
    "error",
  );
});
