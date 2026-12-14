// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import { announceForeground, repeatForeground } from "./foreground-announcement";
import { rememberForeground } from "./foreground-history";

vi.mock("./foreground-history", () => ({ rememberForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("uses the active foreground live region for announcements and repeats", async () => {
  Reflect.deleteProperty(document, "ariaNotify");
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <>
          <div data-foreground-announcer="root" aria-live="polite" aria-atomic="true" />
          <Dialog>
            <DialogTrigger>Open</DialogTrigger>
            <DialogContent>
              <DialogTitle>Example</DialogTitle>
              <Dialog>
                <DialogTrigger>Open child</DialogTrigger>
                <DialogContent>
                  <DialogTitle>Child</DialogTitle>
                  <DialogClose>Close child</DialogClose>
                </DialogContent>
              </Dialog>
            </DialogContent>
          </Dialog>
        </>,
      ),
    );
    const region = container.querySelector<HTMLElement>('[data-foreground-announcer="root"]');
    if (!region) throw new Error("Missing root announcer");
    announceForeground("Ready.");
    expect(region.textContent).toBe("Ready.");
    expect(rememberForeground).toHaveBeenCalledExactlyOnceWith("Ready.", undefined);
    const original = region.firstChild;
    repeatForeground("Ready.");
    expect(region.textContent).toBe("Ready.");
    expect(region.firstChild).not.toBe(original);
    expect(rememberForeground).toHaveBeenCalledTimes(1);

    await act(async () => container.querySelector<HTMLButtonElement>("button")?.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const dialogRegion = dialog?.querySelector<HTMLElement>("[data-foreground-announcer]");
    if (!dialogRegion) throw new Error("Missing dialog announcer");
    announceForeground("Dialog update.");
    expect(dialogRegion.textContent).toBe("Dialog update.");
    expect(region.textContent).toBe("Ready.");
    const childTrigger = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Open child",
    );
    if (!childTrigger) throw new Error("Missing child dialog trigger");
    await act(async () => childTrigger.click());
    const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
    const childRegion = dialogs.at(-1)?.querySelector<HTMLElement>("[data-foreground-announcer]");
    if (!childRegion) throw new Error("Missing child announcer");
    repeatForeground("Dialog update.");
    expect(childRegion.textContent).toBe("Dialog update.");
    const closeChild = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Close child",
    );
    if (!closeChild) throw new Error("Missing child dialog close");
    await act(async () => closeChild.click());
    repeatForeground("Parent update.");
    expect(dialogRegion.textContent).toBe("Parent update.");
    focused.mockReturnValue(false);
    announceForeground("Background.");
    repeatForeground("Background.");
    expect(dialogRegion.textContent).toBe("Parent update.");
    expect(rememberForeground).toHaveBeenCalledTimes(2);
    focused.mockReturnValue(true);
    visibility.mockReturnValue("hidden");
    announceForeground("Hidden.");
    repeatForeground("Hidden.");
    expect(dialogRegion.textContent).toBe("Parent update.");
    expect(rememberForeground).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    visibility.mockRestore();
    vi.clearAllMocks();
  }
});

it("uses ariaNotify without updating the fallback", () => {
  const notify = vi.fn();
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const region = document.body.appendChild(document.createElement("div"));
  region.dataset.foregroundAnnouncer = "root";
  try {
    announceForeground("Ready.");
    repeatForeground("Ready.");
    expect(notify.mock.calls).toEqual([["Ready."], ["Ready."]]);
    expect(region.textContent).toBe("");
  } finally {
    region.remove();
    focused.mockRestore();
    Reflect.deleteProperty(document, "ariaNotify");
    vi.clearAllMocks();
  }
});
