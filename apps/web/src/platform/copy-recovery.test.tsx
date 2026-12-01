// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Transcript } from "../transcript/transcript";
import { toastForeground } from "../feedback/foreground-toast";
import { writeClipboardText } from "./clipboard";
import { CopyRecovery } from "./copy-recovery";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(document, "execCommand");
});

it.each([true, false])(
  "copies a transcript message over LAN HTTP, automatic: %s",
  async (works) => {
    vi.stubGlobal("navigator", {});
    let selected = "";
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: () => {
        selected = (document.activeElement as HTMLTextAreaElement).value;
        return works;
      },
    });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <CopyRecovery />
            <Transcript
              messages={[
                {
                  id: "one",
                  role: "assistant",
                  parts: [{ id: "part", type: "text", text: "Assistant answer", streaming: false }],
                },
              ]}
            />
          </>,
        ),
      );
      const copy = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy assistant message",
      )!;
      copy.focus();
      await act(async () => copy.click());
      expect(selected).toBe("Assistant answer");
      if (works) {
        expect(toastForeground).toHaveBeenCalledWith("Message copied.", "success");
        expect(document.activeElement).toBe(copy);
      } else {
        expect(toastForeground).not.toHaveBeenCalledWith("Message copied.", "success");
        expect(document.querySelector<HTMLTextAreaElement>("#copy-recovery-text")?.value).toBe(
          "Assistant answer",
        );
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it.each([false, true])(
  "offers selected manual text and restores focus with an existing dialog: %s",
  async (insideDialog) => {
    vi.stubGlobal("navigator", {});
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let result: boolean | undefined;
    const copy = (
      <button
        type="button"
        onClick={() => void writeClipboardText("copy this text").then((value) => (result = value))}
      >
        Copy
      </button>
    );
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <CopyRecovery />
            {insideDialog ? (
              <Dialog open>
                <DialogContent showCloseButton={false}>
                  <DialogTitle>Existing dialog</DialogTitle>
                  {copy}
                </DialogContent>
              </Dialog>
            ) : (
              copy
            )}
          </>,
        ),
      );
      const trigger = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Copy",
      )!;
      trigger.focus();
      await act(async () => trigger.click());
      expect(result).toBe(false);
      const input = document.querySelector<HTMLTextAreaElement>("#copy-recovery-text")!;
      expect(input.value).toBe("copy this text");
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
      expect(document.body.textContent).toContain("could not copy automatically");
      const close = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Close",
      )!;
      await act(async () => close.click());
      await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
      if (insideDialog)
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Existing dialog");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      focused.mockRestore();
    }
  },
);
