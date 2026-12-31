// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { InputRequests } from "../inputs/input-requests";
import { SessionStatus } from "../sessions/presentation/session-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("pauses waiting while an extension input dialog is open", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const activeElement = vi.spyOn(document, "activeElement", "get");
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "waiting",
    inputs: [{ id: "input", sessionId: "one", title: "Input", method: "confirm", message: "OK?" }],
    diagnostics: [],
    entries: [],
  };
  try {
    await act(async () =>
      root.render(
        <>
          <InputRequests session={session} connected />
          <SessionStatus session={session} connected feedback={{ periodicIntervalSeconds: 2 }} />
        </>,
      ),
    );
    await act(async () => vi.advanceTimersByTime(100));
    const dialog = document.querySelector("[data-input-request-session]");
    expect(dialog?.contains(document.activeElement)).toBe(true);
    notify.mockClear();
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalledWith("Waiting for input.");
    activeElement.mockReturnValue(document.body);
    notify.mockClear();
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalledWith("Waiting for input.");
    activeElement.mockRestore();
    const later = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Handle later",
    );
    if (!later) throw new Error("Missing Handle later");
    await act(async () => later.click());
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
  } finally {
    activeElement.mockRestore();
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("does not suppress waiting for a different or closing input dialog", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const dialog = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "waiting",
    inputs: [{ id: "input", sessionId: "one", title: "Input", method: "confirm", message: "OK?" }],
    diagnostics: [],
    entries: [],
  };
  try {
    dialog.dataset.inputRequestSession = "another-session";
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicIntervalSeconds: 2 }} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    notify.mockClear();
    dialog.dataset.inputRequestSession = "one";
    dialog.setAttribute("data-closed", "");
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
  } finally {
    await act(async () => root.unmount());
    dialog.remove();
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});
