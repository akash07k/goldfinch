// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { SessionStatus } from "./session-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("reports selected activity and context, and repeats foreground speech or Toasts", async () => {
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    model: { provider: "provider", id: "model", name: "Example" },
    thinkingLevel: "high",
    contextUsage: { tokens: 1000, contextWindow: 2000, percent: 50 },
    queues: { steering: ["one", "two"], followUp: ["later"] },
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const target = document.createElement("button");
  const editor = document.createElement("input");
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(target, editor);
  async function press(element: HTMLElement, options: KeyboardEventInit) {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...options });
    await act(async () => element.dispatchEvent(event));
    return event;
  }
  try {
    await act(async () => root.render(<SessionStatus session={session} connected />));
    target.focus();
    expect((await press(target, { key: "F9" })).defaultPrevented).toBe(true);
    expect(notify).toHaveBeenLastCalledWith("No foreground announcements yet.");
    await press(target, { key: "F4" });
    expect(notify).toHaveBeenLastCalledWith(
      "Session streaming. 2 steering and 1 follow-up messages queued.",
    );
    await press(target, { key: "F4", shiftKey: true });
    expect(notify).toHaveBeenLastCalledWith(
      "Model Example, provider. Thinking level high. Context usage 50 percent. 1000 estimated tokens used; maximum 2000 tokens.",
    );
    expect(container.textContent).toContain("Context usage 50 percent");
    const beforeToast = notify.mock.calls.length;
    await act(async () => toastForeground("Saved.", "success"));
    expect(notify).toHaveBeenCalledTimes(beforeToast);
    await press(target, { key: "F9" });
    expect(notify).toHaveBeenLastCalledWith("Saved.");
    expect(document.activeElement).toBe(target);

    await act(async () =>
      root.render(
        <SessionStatus
          session={{
            ...session,
            sessionId: "two",
            activity: "idle",
            idle: true,
            model: undefined,
            thinkingLevel: undefined,
            contextUsage: { tokens: null, contextWindow: 2000, percent: null },
            queues: { steering: [], followUp: [] },
          }}
          connected
        />,
      ),
    );
    await press(target, { key: "F4", shiftKey: true });
    expect(notify).toHaveBeenLastCalledWith(
      "Model unavailable. Thinking level unavailable. Context usage unavailable. Estimated tokens unavailable; maximum 2000 tokens.",
    );
    expect(container.textContent).toContain("Context usage unavailable");
    focus.mockReturnValue(false);
    announceForeground("Not foreground");
    focus.mockReturnValue(true);
    await press(target, { key: "F9" });
    expect(notify).toHaveBeenLastCalledWith(
      "Model unavailable. Thinking level unavailable. Context usage unavailable. Estimated tokens unavailable; maximum 2000 tokens.",
    );
    expect((await press(editor, { key: "F4" })).defaultPrevented).toBe(false);
    expect((await press(target, { key: "F4", isComposing: true })).defaultPrevented).toBe(false);
    const field = dialog.appendChild(document.createElement("input"));
    document.body.append(dialog);
    const latest = notify.mock.lastCall?.[0];
    expect((await press(field, { key: "F4" })).defaultPrevented).toBe(true);
    expect(notify).toHaveBeenLastCalledWith(
      "Close the dialog or menu to use session status shortcuts.",
    );
    for (let index = 0; index < 2; index++) {
      expect((await press(field, { key: "F9" })).defaultPrevented).toBe(true);
      expect(notify).toHaveBeenLastCalledWith(latest);
    }
    const select = dialog.appendChild(document.createElement("select"));
    expect((await press(select, { key: "F9" })).defaultPrevented).toBe(true);
    expect(notify).toHaveBeenLastCalledWith(latest);
    expect((await press(select, { key: "F4" })).defaultPrevented).toBe(false);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    editor.remove();
    dialog.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
  }
});

it("opens the first status snapshot on a double press and restores focus", async () => {
  let now = 100;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const notify = vi.fn();
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  const target = document.createElement("button");
  document.body.append(container, target);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    queues: { steering: ["one", "two"], followUp: ["later"] },
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const press = async (target: HTMLElement, options: KeyboardEventInit) => {
    await act(async () =>
      target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...options })),
    );
  };
  try {
    await act(async () => root.render(<SessionStatus session={session} connected />));
    target.focus();
    await press(target, { key: "F4" });
    expect(notify).toHaveBeenLastCalledWith(
      "Session streaming. 2 steering and 1 follow-up messages queued.",
    );
    await act(async () =>
      root.render(
        <SessionStatus
          session={{
            ...session,
            activity: "idle",
            idle: true,
            queues: { steering: [], followUp: [] },
          }}
          connected
        />,
      ),
    );
    now += 500;
    await press(target, { key: "F4" });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Session status");
    expect([...dialog!.querySelectorAll("dt")].map((item) => item.textContent)).toEqual([
      "Activity",
      "Steering messages queued",
      "Follow-up messages queued",
    ]);
    expect([...dialog!.querySelectorAll("dd")].map((item) => item.textContent)).toEqual([
      "streaming",
      "2",
      "1",
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(dialog?.contains(document.activeElement)).toBe(true);
    await press(document.activeElement as HTMLElement, { key: "Escape" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(target);

    now += 2000;
    await press(target, { key: "F4" });
    now += 1001;
    await press(target, { key: "F4" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(notify).toHaveBeenCalledTimes(3);
    await press(target, { key: "F4", repeat: true });
    expect(notify).toHaveBeenCalledTimes(3);
    now += 1;
    await press(target, { key: "F4", shiftKey: true });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    clock.mockRestore();
    focus.mockRestore();
  }
});

it("opens structured F9 details when available and plain text for a Toast", async () => {
  let now = 100;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const notify = vi.fn();
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  const target = document.createElement("button");
  document.body.append(container, target);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: true,
    model: { provider: "provider", id: "model", name: "Example" },
    thinkingLevel: "high",
    contextUsage: { tokens: 1000, contextWindow: 2000, percent: 50 },
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const press = async (target: HTMLElement, options: KeyboardEventInit) => {
    await act(async () =>
      target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...options })),
    );
  };
  try {
    await act(async () => root.render(<SessionStatus session={session} connected />));
    target.focus();
    await press(target, { key: "F4", shiftKey: true });
    now += 500;
    await press(target, { key: "F4", shiftKey: true });
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Model and context");
    expect(dialog?.textContent).toContain("Example");
    expect(dialog?.textContent).toContain("1000");
    expect(notify).toHaveBeenCalledTimes(1);
    await press(document.activeElement as HTMLElement, { key: "Escape" });
    await press(target, { key: "F9" });
    await act(async () => toastForeground("New notice.", "info"));
    now += 500;
    await press(target, { key: "F9" });
    dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Model and context");
    expect(dialog?.textContent).toContain("Example");
    expect(dialog?.textContent).toContain("1000");
    expect(notify).toHaveBeenCalledTimes(2);
    await press(document.activeElement as HTMLElement, { key: "Escape" });
    expect(document.activeElement).toBe(target);

    await act(async () => toastForeground("Saved.", "success"));
    now += 2000;
    await press(target, { key: "F9" });
    now += 500;
    await press(target, { key: "F9" });
    dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Announcement");
    expect(dialog?.textContent).toContain("Saved.");
    expect(dialog?.querySelector("dl")).toBeNull();
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () => {
      [...dialog!.querySelectorAll("button")].find((item) => item.textContent === "Close")?.click();
    });

    expect(document.activeElement).toBe(target);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    clock.mockRestore();
    focus.mockRestore();
  }
});

it("keeps the first native F9 snapshot when its response arrives after the second press", async () => {
  let now = 100;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const notify = vi.fn();
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  let resolve!: (value: unknown) => void;
  const invoke = vi.fn(() => new Promise<unknown>((complete) => (resolve = complete)));
  const previousDesktop = Object.getOwnPropertyDescriptor(window, "__TAURI__");
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  const container = document.createElement("div");
  const target = document.createElement("button");
  document.body.append(container, target);
  const root = createRoot(container);
  const press = async () => {
    await act(async () =>
      target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "F9" })),
    );
  };
  try {
    await act(async () => root.render(<SessionStatus session={null} connected />));
    target.focus();
    await press();
    now += 500;
    await press();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      resolve({ message: "Earlier", details: { title: "First snapshot", text: "Earlier" } });
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith("Earlier");
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("First snapshot");
    expect(dialog?.textContent).toContain("Earlier");
    expect(invoke).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    if (previousDesktop) Object.defineProperty(window, "__TAURI__", previousDesktop);
    else Reflect.deleteProperty(window, "__TAURI__");
    container.remove();
    target.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    clock.mockRestore();
    focus.mockRestore();
  }
});

it.each(["focus moved", "focus moved and returned", "another dialog opened"])(
  "does not open delayed F9 details when %s",
  async (change) => {
    let now = 100;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let resolve!: (value: unknown) => void;
    const invoke = vi.fn(() => new Promise<unknown>((complete) => (resolve = complete)));
    const previousDesktop = Object.getOwnPropertyDescriptor(window, "__TAURI__");
    Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
    const container = document.createElement("div");
    const target = document.createElement("button");
    const other = document.createElement("button");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(container, target, other);
    const root = createRoot(container);
    const press = async () => {
      await act(async () =>
        target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "F9" })),
      );
    };
    try {
      await act(async () => root.render(<SessionStatus session={null} connected />));
      target.focus();
      await press();
      now += 500;
      await press();
      if (change === "another dialog opened") document.body.append(dialog);
      else {
        other.focus();
        if (change === "focus moved and returned") target.focus();
      }
      await act(async () => {
        resolve({ message: "Earlier", details: { title: "First snapshot", text: "Earlier" } });
      });
      expect(document.body.textContent).not.toContain("First snapshot");
      expect(document.activeElement).toBe(change === "focus moved" ? other : target);
    } finally {
      await act(async () => root.unmount());
      if (previousDesktop) Object.defineProperty(window, "__TAURI__", previousDesktop);
      else Reflect.deleteProperty(window, "__TAURI__");
      container.remove();
      target.remove();
      other.remove();
      dialog.remove();
      clock.mockRestore();
      focus.mockRestore();
    }
  },
);
