// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import App from "./App";
import { subscribeFoundation } from "./platform/foundation";
import { announceForeground } from "./feedback/foreground-announcement";
import { toastForeground } from "./feedback/foreground-toast";
import { desktopAction, hasDesktop, openBrowserTaskManager } from "./platform/platform";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
  saveNavigation: vi.fn(),
}));
vi.mock("./platform/platform", () => ({
  desktopAction: vi.fn().mockRejectedValue(new Error("unavailable")),
  desktopStatus: vi.fn(),
  desktopVersion: vi.fn().mockResolvedValue("0.1.0"),
  checkUpdates: vi.fn().mockResolvedValue({ status: "no-update" }),
  hasDesktop: vi.fn(() => false),
  openBrowserTaskManager: vi.fn(),
  chooseWorkingDirectory: vi.fn(),
}));
vi.mock("./feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("./feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("opens the browser task manager only for the chosen shortcut and reports failures", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(openBrowserTaskManager).mockResolvedValue();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const press = async (options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: "Delete",
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      await act(async () => container.dispatchEvent(event));
      return event;
    };
    expect((await press()).defaultPrevented).toBe(true);
    expect(openBrowserTaskManager).toHaveBeenCalledOnce();
    await press({ repeat: true });
    await press({ isComposing: true });
    await press({ keyCode: 229 });
    await press({ ctrlKey: true });
    await press({ metaKey: true });
    const help = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Keyboard shortcuts",
    );
    if (!help) throw new Error("Missing Keyboard shortcuts button");
    await act(async () => help.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Alt+Shift+G: show the running Goldfinch window.",
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Alt+Ctrl+X: quit Goldfinch",
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Alt+Ctrl+F9: repeat the latest announcement",
    );
    expect((await press()).defaultPrevented).toBe(false);
    expect(openBrowserTaskManager).toHaveBeenCalledOnce();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    vi.mocked(openBrowserTaskManager).mockRejectedValueOnce("WebView unavailable");
    await press();
    expect(container.textContent).not.toContain("WebView unavailable");
    expect(toastForeground).toHaveBeenCalledWith("WebView unavailable", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("blocks the browser task manager shortcut without consuming Stop", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const listener = vi.fn();
  document.addEventListener("keydown", listener);
  try {
    await act(async () => root.render(<App />));
    const press = async (options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      await act(async () => container.dispatchEvent(event));
      return event;
    };
    expect((await press()).defaultPrevented).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    expect((await press({ isComposing: true })).defaultPrevented).toBe(false);
    expect((await press({ ctrlKey: true })).defaultPrevented).toBe(false);
  } finally {
    document.removeEventListener("keydown", listener);
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("moves to the toolbar with Alt+; unless a dialog is open", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const press = async () => {
      const event = new KeyboardEvent("keydown", {
        key: ";",
        code: "Semicolon",
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      await act(async () => (document.activeElement ?? document.body).dispatchEvent(event));
      return event;
    };
    const toolbar = container.querySelector('[role="toolbar"][aria-label="Main actions"]');
    expect((await press()).defaultPrevented).toBe(true);
    expect(toolbar?.contains(document.activeElement)).toBe(true);
    const help = document.activeElement as HTMLButtonElement;
    await act(async () => help.click());
    expect((await press()).defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("opens shortcut help at the top and restores the invoking focus", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const help = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Keyboard shortcuts",
    );
    if (!help) throw new Error("Missing Keyboard shortcuts button");
    expect(
      container.querySelector('main > [role="toolbar"][aria-label="Main actions"] > button'),
    ).toBe(help);
    expect(help.getAttribute("aria-keyshortcuts")).toBe("Control+/");
    const f1 = new KeyboardEvent("keydown", { key: "F1", bubbles: true, cancelable: true });
    await act(async () => help.dispatchEvent(f1));
    expect(f1.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    help.focus();
    await act(async () => help.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Keyboard shortcuts");
    expect(dialog?.textContent).not.toContain("Alt+Shift+G: show the running Goldfinch window.");
    expect(dialog?.textContent).toContain("Alt+Shift+N: open or close notifications.");
    expect(dialog?.textContent).toContain("Alt+Shift+O: open Connections.");
    expect(dialog?.textContent).toContain("Ctrl+K: open session search");
    expect(dialog?.textContent).toContain("Shift+F10 or Applications: open actions");
    expect(dialog?.textContent).toContain("Alt+B: browse for files or folders");
    expect(dialog?.textContent).toContain("Alt+S: start the applicable action");
    expect(dialog?.textContent).toContain("Alt+C: cancel the applicable action");
    expect(dialog?.textContent).toContain("Alt+Shift+Up: browse the current session");
    expect(dialog?.textContent).toContain("Ctrl+Up: edit the latest user message");
    expect(dialog?.textContent).toContain("Alt+1 through Alt+0: preview a recent message");
    expect(dialog?.textContent).toContain("Alt+R: open and move to the latest reasoning");
    expect(dialog?.textContent).toContain("Alt+Enter: toggle and save");
    expect(dialog?.textContent).toContain("Alt+Shift+C: copy only");
    expect(dialog?.textContent).toContain("including Ctrl+Enter");
    expect(dialog?.textContent).not.toContain("Alt+Ctrl+X");
    expect(dialog?.textContent).not.toContain("Alt+Ctrl+F9");
    expect(dialog?.textContent).toContain("F6: move to toast messages");
    expect([...(dialog?.querySelectorAll("h3") ?? [])].map((item) => item.textContent)).toEqual([
      "General",
      "Sessions",
      "Announcements and notifications",
      "Messages",
      "Session history",
      "Composer and questions",
    ]);
    expect(dialog?.textContent).toContain("Enter /tree in the composer");
    expect(dialog?.textContent).toContain("accept a highlighted composer suggestion");
    expect(dialog?.textContent).toContain(
      "Press F4, Shift+F4, or F9 twice within one second to read its details.",
    );
    expect(dialog?.contains(document.activeElement)).toBe(true);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(help);
    const other = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Settings",
    )!;
    other.focus();
    await act(async () =>
      other.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", code: "Slash", ctrlKey: true, bubbles: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(other);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("requests full Quit only for a foreground, non-repeating Alt+Ctrl+X", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  vi.mocked(desktopAction).mockResolvedValue();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    vi.mocked(desktopAction).mockClear();
    const press = async (options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: "x",
        altKey: true,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      await act(async () => container.dispatchEvent(event));
      return event;
    };
    expect((await press()).defaultPrevented).toBe(false);
    expect(desktopAction).not.toHaveBeenCalled();
    vi.mocked(hasDesktop).mockReturnValue(true);
    expect((await press()).defaultPrevented).toBe(true);
    expect(desktopAction).toHaveBeenCalledExactlyOnceWith("quit");
    await press({ repeat: true });
    await press({ isComposing: true });
    await press({ shiftKey: true });
    focus.mockReturnValue(false);
    await press();
    expect(desktopAction).toHaveBeenCalledOnce();
    focus.mockReturnValue(true);
    vi.mocked(desktopAction).mockRejectedValueOnce("Cannot start the Quit check.");
    await press();
    expect(container.textContent).toContain("Cannot start the Quit check.");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Cannot start the Quit check.", "error");
  } finally {
    focus.mockRestore();
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("opens from text fields and leaves composition and modal interactions alone", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const input = document.createElement("input");
  const textarea = document.createElement("textarea");
  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  const modal = document.createElement("div");
  modal.setAttribute("role", "menu");
  try {
    await act(async () => root.render(<App />));
    document.body.append(input, textarea, editable);
    const press = async (target: HTMLElement, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: "/",
        code: "Slash",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      await act(async () => target.dispatchEvent(event));
      return event;
    };
    for (const target of [input, textarea, editable]) {
      target.focus();
      expect((await press(target)).defaultPrevented).toBe(true);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      await act(async () =>
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
      );
      expect(document.activeElement).toBe(target);
    }
    expect((await press(container, { isComposing: true })).defaultPrevented).toBe(false);
    document.body.append(modal);
    expect((await press(modal)).defaultPrevented).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    modal.setAttribute("role", "dialog");
    expect((await press(modal)).defaultPrevented).toBe(false);
    modal.remove();
    expect(
      (await press(container, { key: "?", ctrlKey: false, shiftKey: true })).defaultPrevented,
    ).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      container.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "'",
          code: "Quote",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(announceForeground).toHaveBeenLastCalledWith(
      "The session tree is unavailable or empty.",
    );
  } finally {
    modal.remove();
    input.remove();
    textarea.remove();
    editable.remove();
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
