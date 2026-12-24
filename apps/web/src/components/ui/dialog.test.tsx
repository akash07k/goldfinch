// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps long dialog content scrollable and its last action focusable", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Dialog>
          <DialogTrigger>Open long dialog</DialogTrigger>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Long dialog</DialogTitle>
            <div style={{ height: "200vh" }}>Content</div>
            <button type="button">Last action</button>
          </DialogContent>
        </Dialog>,
      ),
    );
    const trigger = container.querySelector("button")!;
    await act(async () => trigger.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.classList.contains("max-h-[calc(100vh-2rem)]")).toBe(true);
    expect(dialog.classList.contains("overflow-y-auto")).toBe(true);
    const action = [...dialog.querySelectorAll("button")].find(
      (item) => item.textContent === "Last action",
    )!;
    action.focus();
    expect(document.activeElement).toBe(action);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["controlled", "uncontrolled"] as const)(
  "only dismisses a %s dialog on unhandled bare Escape",
  async (mode) => {
    function Example() {
      const [open, setOpen] = useState(false);
      return (
        <Dialog {...(mode === "controlled" ? { open, onOpenChange: setOpen } : {})}>
          <DialogTrigger>Open</DialogTrigger>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Example</DialogTitle>
            <button type="button" onKeyDown={(event) => event.preventDefault()}>
              Child handles keys
            </button>
            <button type="button">Plain target</button>
          </DialogContent>
        </Dialog>
      );
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) => {
      const found = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing ${text}`);
      return found;
    };
    const escape = async (target: HTMLElement, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        ...options,
      });
      await act(async () => target.dispatchEvent(event));
      return event;
    };
    try {
      await act(async () => root.render(<Example />));
      await act(async () => button("Open").click());
      const target = button("Plain target");
      for (const options of [
        { altKey: true },
        { ctrlKey: true },
        { metaKey: true },
        { shiftKey: true },
        { isComposing: true },
        { keyCode: 229 },
      ]) {
        expect((await escape(target, options)).defaultPrevented).toBe(false);
        expect(document.querySelector('[role="dialog"]')).toBeTruthy();
      }
      await escape(button("Child handles keys"));
      expect(document.querySelector('[role="dialog"]')).toBeTruthy();
      await escape(target);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("closes a nested dialog before its parent", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(
        <Dialog>
          <DialogTrigger>Open parent</DialogTrigger>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Parent</DialogTitle>
            <Dialog>
              <DialogTrigger>Open child</DialogTrigger>
              <DialogContent showCloseButton={false}>
                <DialogTitle>Child</DialogTitle>
                <button type="button">Child target</button>
              </DialogContent>
            </Dialog>
          </DialogContent>
        </Dialog>,
      ),
    );
    await act(async () => button("Open parent").click());
    await act(async () => button("Open child").click());
    const escape = async (target: HTMLElement) =>
      act(async () =>
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
    await escape(button("Child target"));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Parent");
    await escape(button("Open child"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("routes action shortcuts only to an enabled, unambiguous action in the active dialog", async () => {
  const browse = vi.fn();
  const start = vi.fn();
  const parentCancel = vi.fn();
  const childCancel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  const press = async (target: HTMLElement, key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key,
      altKey: true,
      bubbles: true,
      cancelable: true,
      ...options,
    });
    await act(async () => target.dispatchEvent(event));
    return event;
  };
  try {
    await act(async () =>
      root.render(
        <Dialog>
          <DialogTrigger>Open parent</DialogTrigger>
          <DialogContent showCloseButton={false}>
            <DialogTitle>Parent</DialogTitle>
            <button type="button" aria-keyshortcuts="Alt+B" onClick={browse}>
              Browse
            </button>
            <button type="button" aria-keyshortcuts="Alt+S" disabled onClick={start}>
              Start
            </button>
            <button type="button" aria-keyshortcuts="Alt+C" onClick={parentCancel}>
              Cancel
            </button>
            <Dialog>
              <DialogTrigger>Open child</DialogTrigger>
              <DialogContent showCloseButton={false}>
                <DialogTitle>Child</DialogTitle>
                <button type="button" aria-keyshortcuts="Alt+C" onClick={childCancel}>
                  Child cancel
                </button>
              </DialogContent>
            </Dialog>
          </DialogContent>
        </Dialog>,
      ),
    );
    await act(async () => button("Open parent").click());
    const target = button("Browse");
    expect((await press(target, "b", { isComposing: true })).defaultPrevented).toBe(false);
    expect((await press(target, "b", { keyCode: 229 })).defaultPrevented).toBe(false);
    expect((await press(target, "b", { repeat: true })).defaultPrevented).toBe(true);
    expect(browse).not.toHaveBeenCalled();
    button("Cancel").focus();
    expect((await press(button("Cancel"), "b")).defaultPrevented).toBe(true);
    expect(browse).toHaveBeenCalledOnce();
    // The action button takes focus, so disabling the starting field cannot drop it.
    expect(document.activeElement).toBe(target);
    expect((await press(target, "s")).defaultPrevented).toBe(false);
    expect(start).not.toHaveBeenCalled();
    await act(async () => button("Open child").click());
    expect((await press(button("Child cancel"), "c")).defaultPrevented).toBe(true);
    expect(childCancel).toHaveBeenCalledOnce();
    expect(parentCancel).not.toHaveBeenCalled();
    const duplicate = document.createElement("button");
    duplicate.setAttribute("aria-keyshortcuts", "Alt+C");
    button("Child cancel").parentElement?.append(duplicate);
    expect((await press(button("Child cancel"), "c")).defaultPrevented).toBe(false);
    expect(childCancel).toHaveBeenCalledOnce();
    duplicate.remove();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
