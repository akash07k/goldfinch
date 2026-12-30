// @vitest-environment happy-dom
import "./test-support/app-feedback-mocks";
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings, type ConversationEvent } from "contracts";
import App from "./App";
import { subscribeFoundation, type Connection } from "./platform/foundation";
import { connectFeedback } from "./feedback/feedback-connection";
import { toastForeground } from "./feedback/foreground-toast";
import { desktopAction, desktopStatus, hasDesktop } from "./platform/platform";

vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn(),
}));

it("does not flood Toasts when desktop status polling repeatedly fails", async () => {
  vi.useFakeTimers();
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(desktopStatus).mockRejectedValue(new Error("Desktop unavailable."));
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(desktopStatus).toHaveBeenCalledTimes(5);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Desktop unavailable.", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.mocked(desktopStatus).mockReset().mockResolvedValue([]);
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("announces compaction and retries for the current session only", async () => {
  let emit!: (event: ConversationEvent) => void;
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    emit = conversation!;
    connection("connected");
    return () => {};
  });
  const notify = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      emit({
        type: "conversation-state",
        session: {
          sessionId: "session",
          cwd: "C:\\project",
          status: "ready",
          idle: true,
          entries: [],
          inputs: [],
          diagnostics: [],
        },
      }),
    );
    notify.mockClear();
    const send = (sessionId: string, event: { type: string; [key: string]: unknown }) =>
      act(async () => emit({ type: "conversation-event", sessionId, event }));
    await send("old", { type: "compaction_start" });
    await send("session", { type: "compaction_start" });
    await send("session", { type: "auto_retry_start", attempt: 2, maxAttempts: 3 });
    expect(notify.mock.calls).toEqual([["Compacting."], ["Retrying response, attempt 2 of 3."]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focused.mockRestore();
    vi.clearAllMocks();
  }
});

it("groups Notifications, Menu, and Sessions in application navigation", async () => {
  let emit!: (event: ConversationEvent) => void;
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    emit = conversation!;
    connection("connected");
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container, [
    {
      cwd: "C:\\project",
      sessionFile: "C:\\project\\one.jsonl",
      persistence: "unpersisted",
      draft: "Saved draft",
    },
  ]);
  try {
    await act(async () => root.render(<App />));
    await act(async () => emit({ type: "conversation-state", session: null }));
    const navigation = container.querySelector('nav[aria-label="Application navigation"]');
    const items = navigation?.querySelectorAll(":scope > ul > li");
    expect(items).toHaveLength(3);
    expect(items?.[0]?.querySelector("#notifications-trigger")).not.toBeNull();
    expect(items?.[1]?.querySelector("#main-menu-disclosure")).not.toBeNull();
    const sessions = items?.[2]?.querySelector<HTMLButtonElement>("#sessions-disclosure");
    expect(sessions?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => sessions?.click());
    expect(sessions?.getAttribute("aria-expanded")).toBe("true");
    expect(items?.[2]?.querySelector("#sessions-content")?.hasAttribute("hidden")).toBe(false);
    await act(async () => emit({ type: "conversation-state", session: null }));
    expect(items?.[2]?.querySelector("#sessions-disclosure")).toBe(sessions);
    expect(sessions?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Review saved local drafts");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("omits draft recovery when no drafts are saved", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const buttons = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(buttons.slice(0, 2)).toEqual(["Notifications", "▸ Menu"]);
    expect(buttons).not.toContain("Review saved local drafts");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("retains a background provider warning and presents its error when focus returns", async () => {
  let receive!: (event: ConversationEvent) => void;
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    receive = conversation;
    connection("connected");
    return () => {};
  });
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => {
      receive({
        type: "conversation-state",
        session: null,
        background: [
          {
            sessionId: "other",
            name: "Original",
            cwd: "C:\\project",
            status: "ready",
            idle: true,
            waiting: false,
            inputs: [],
            diagnostics: [{ type: "warning", message: "Automatic refresh failed." }],
          },
        ],
      });
      receive({
        type: "conversation-notice",
        sessionId: "other",
        level: "error",
        message: "Automatic refresh failed.",
      });
    });
    expect(container.textContent).toContain("Background session errors and warnings");
    expect(container.textContent).toContain("Automatic refresh failed.");
    expect(
      container.querySelector("#background-errors-title")?.parentElement?.textContent,
    ).toContain("Session Original");
    await act(async () =>
      receive({
        type: "conversation-state",
        session: null,
        background: [
          {
            sessionId: "other",
            name: "Renamed",
            cwd: "C:\\project",
            status: "ready",
            idle: true,
            waiting: false,
            inputs: [],
            diagnostics: [{ type: "warning", message: "Automatic refresh failed." }],
          },
        ],
      }),
    );
    expect(
      container.querySelector("#background-errors-title")?.parentElement?.textContent,
    ).toContain("Session Renamed");
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Automatic refresh failed. Session: Renamed",
      "error",
    );
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
    await act(async () =>
      receive({
        type: "conversation-notice",
        sessionId: "other",
        level: "warning",
        message: "Automatic provider catalog refresh failed.",
      }),
    );
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Automatic provider catalog refresh failed. Session: Renamed",
      "warning",
    );
    vi.mocked(toastForeground).mockReturnValueOnce(false);
    await act(async () =>
      receive({
        type: "conversation-notice",
        sessionId: "other",
        level: "warning",
        message: "Automatic provider catalog refresh timed out.",
      }),
    );
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Automatic provider catalog refresh timed out. Session: Renamed",
      "warning",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps the version in Settings rather than on the main page", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1.2.3", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).not.toContain("Connected backend version 1.2.3");
    await act(async () =>
      container.dispatchEvent(
        new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }),
      ),
    );
    expect(document.body.textContent).toContain("Connected backend version 1.2.3");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("shows reconnect status once without losing its focus target", async () => {
  let connectionChanged!: (connection: Connection) => void;
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    connectionChanged = connection;
    state({ type: "foundation-state", appVersion: "1.2.3", settings: defaultSettings });
    conversation?.({ type: "conversation-state", session: null, background: [] });
    connection("connected");
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => connectionChanged("reconnecting"));
    expect(
      [...container.querySelectorAll("p")].filter(
        (element) => element.textContent === "Connection lost. Reconnecting.",
      ),
    ).toHaveLength(1);
    expect(container.querySelector("#session-connection-recovery")?.textContent).toBe(
      "Connection lost. Reconnecting.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
