// @vitest-environment happy-dom
import "./test-support/app-feedback-mocks";
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings, type ConversationEvent, type FoundationStateEvent } from "contracts";
import App from "./App";
import { subscribeFoundation, type Connection } from "./platform/foundation";
import { loadConversationSelection } from "./conversation/conversation";
import { connectFeedback } from "./feedback/feedback-connection";
import { reportHistoryError } from "./feedback/foreground-history";
import { toastForeground } from "./feedback/foreground-toast";
import { desktopAction, desktopStatus, hasDesktop } from "./platform/platform";
import { setRemoteMode } from "./platform/http";
import { loadLocalNetwork } from "./settings/local-network/local-network-api";

it("announces connection loss once until restored without live status regions", async () => {
  let connectionChanged!: (connection: Connection, reason?: string) => void;
  const notify = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection) => {
    connectionChanged = connection;
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => connectionChanged("connected"));
    await act(async () => connectionChanged("reconnecting"));
    expect(container.textContent).toContain("Connection lost. Reconnecting.");
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () => connectionChanged("connecting"));
    await act(async () => connectionChanged("reconnecting"));
    await act(async () => connectionChanged("connected"));
    expect(notify.mock.calls.map(([message]) => message)).toEqual([
      "Connection lost. Reconnecting.",
      "Connection restored.",
    ]);
    notify.mockClear();
    await act(async () => connectionChanged("reconnecting", "The stream stopped responding."));
    await act(async () => connectionChanged("connected"));
    expect(notify.mock.calls.map(([message]) => message)).toEqual(["Connection restored."]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focused.mockRestore();
    vi.clearAllMocks();
  }
});

it("distinguishes remote background speech from local desktop feedback", async () => {
  setRemoteMode(true);
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain(
      "Background speech for the remote backend is unavailable.",
    );
    expect(container.textContent).toContain("Local desktop feedback:");
    expect(container.textContent).toContain("Connecting desktop feedback");
    expect(connectFeedback).toHaveBeenCalledOnce();
    expect(vi.mocked(connectFeedback).mock.calls[0]?.[4]?.()).toBe(false);
    vi.mocked(connectFeedback).mockClear();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.mocked(desktopAction).mockRejectedValue(new Error("unavailable"));
    await act(async () => root.render(<App key="browser" />));
    expect(container.textContent).toContain("Background speech is unavailable in this browser.");
    expect(container.textContent).not.toContain("Local desktop feedback:");
    expect(connectFeedback).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.mocked(desktopAction).mockRejectedValue(new Error("unavailable"));
    vi.clearAllMocks();
  }
});

it("explains the foreground fallback without claiming native speech is unavailable", async () => {
  Reflect.deleteProperty(document, "ariaNotify");
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain("does not support ariaNotify");
    expect(container.textContent).toContain("uses a live region for foreground announcements");
    expect(container.textContent).toContain(
      "Update your browser or WebView runtime for ariaNotify.",
    );
    expect(
      container.querySelector('[data-foreground-announcer="root"][aria-live="polite"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain(
      "Local desktop conversation feedback can still use native speech.",
    );
    Object.defineProperty(document, "ariaNotify", { configurable: true, value: vi.fn() });
    await act(async () => root.render(<App />));
    expect(container.textContent).not.toContain("does not support ariaNotify");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("toasts distinct stream failures and reports them again after recovery", async () => {
  let state!: (event: FoundationStateEvent) => void;
  let failure!: (message: string) => void;
  vi.mocked(subscribeFoundation).mockImplementation((onState, _connection, onError) => {
    state = onState;
    failure = onError;
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => failure("Invalid state."));
    expect(container.textContent).toContain("Invalid state.");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => failure("Invalid state."));
    await act(async () => failure("Stream failed."));
    await act(async () =>
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    );
    await act(async () => failure("Invalid state."));
    expect(vi.mocked(toastForeground).mock.calls).toEqual([
      ["Invalid state.", "error"],
      ["Stream failed.", "error"],
      ["Invalid state.", "error"],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("applies updated event speech preferences without hiding completion activity", async () => {
  let state!: (event: FoundationStateEvent) => void;
  let receive!: (event: ConversationEvent) => void;
  const notify = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  vi.mocked(subscribeFoundation).mockImplementation((onState, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    state = onState;
    receive = conversation;
    connection("connected");
    return () => {};
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const session = {
      sessionId: "id",
      name: "Example",
      cwd: "C:\\project",
      status: "ready" as const,
      idle: false,
      entries: [],
      inputs: [],
      diagnostics: [],
    };
    await act(async () => {
      state({
        type: "foundation-state",
        appVersion: "1",
        settings: { ...defaultSettings, feedback: { events: { completion: { speech: false } } } },
      });
      receive({ type: "conversation-state", session });
      receive({
        type: "conversation-state",
        session: { ...session, idle: true, responseOutcome: { id: "one", status: "finished" } },
      });
    });
    expect(notify).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Session Example: Response finished.");
    await act(async () => {
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
      receive({
        type: "conversation-state",
        session: { ...session, idle: true, responseOutcome: { id: "two", status: "finished" } },
      });
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith("Response finished.");
    const background = { ...session, sessionId: "other", name: "Other", waiting: false };
    await act(async () => {
      receive({ type: "conversation-state", session, background: [background] });
      receive({
        type: "conversation-state",
        session: { ...session, idle: true, responseOutcome: { id: "three", status: "stopped" } },
        background: [
          { ...background, idle: true, responseOutcome: { id: "four", status: "finished" } },
        ],
      });
    });
    expect(notify.mock.calls.map(([message]) => message)).toEqual([
      "Response finished.",
      "Response stopped.",
      "Session Other: Response finished.",
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focused.mockRestore();
    vi.clearAllMocks();
  }
});

it("connects desktop feedback and disconnects it on unmount", async () => {
  const disconnect = vi.fn();
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(connectFeedback).mockReturnValue(disconnect);
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(connectFeedback).toHaveBeenCalledOnce();
    const report = vi.mocked(connectFeedback).mock.calls[0]?.[0];
    if (!report) throw new Error("Missing feedback error handler");
    await act(async () => report("Feedback failed."));
    expect(container.textContent).toContain("Feedback failed.");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Feedback failed.", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    expect(disconnect).toHaveBeenCalledOnce();
    vi.clearAllMocks();
  }
});

it("offers an explicit retry after desktop feedback disconnects", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const firstDisconnect = vi.fn();
  const secondDisconnect = vi.fn();
  const thirdDisconnect = vi.fn();
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(connectFeedback)
    .mockImplementationOnce(() => firstDisconnect)
    .mockImplementationOnce((report) => {
      report("Desktop feedback failed again.");
      return secondDisconnect;
    })
    .mockImplementationOnce((_report, onConnection) => {
      onConnection?.("2");
      return thirdDisconnect;
    });
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const report = vi.mocked(connectFeedback).mock.calls[0]?.[0];
    if (!report) throw new Error("Missing feedback error handler");
    await act(async () => report("Desktop feedback failed: unavailable"));
    expect(container.textContent).toContain("Some feedback may already have been announced");
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Reconnect desktop feedback",
    );
    if (!retry) throw new Error("Missing feedback reconnect action");
    retry.focus();
    await act(async () => retry.click());
    expect(firstDisconnect).toHaveBeenCalledOnce();
    expect(connectFeedback).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Desktop feedback failed again.");
    const retryAgain = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Reconnect desktop feedback",
    );
    if (!retryAgain) throw new Error("Missing second feedback reconnect action");
    expect(document.activeElement).toBe(retryAgain);
    retryAgain.focus();
    await act(async () => retryAgain.click());
    expect(secondDisconnect).toHaveBeenCalledOnce();
    expect(connectFeedback).toHaveBeenCalledTimes(3);
    expect(container.textContent).not.toContain("Desktop feedback failed: unavailable");
    expect(document.activeElement?.textContent).toBe("Desktop feedback connected.");
    expect(toastForeground).not.toHaveBeenCalledWith("Desktop feedback reconnected.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.mocked(connectFeedback).mockReset();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("reports history persistence failure without trying to persist that report", async () => {
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => reportHistoryError(new Error("storage failed")));
    await act(async () => reportHistoryError(new Error("storage failed")));
    expect(container.textContent).toContain("Announcement history unavailable: storage failed");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Announcement history unavailable: storage failed",
      "error",
      false,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("reports only the current history failure when focus returns", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => reportHistoryError(new Error("first")));
    await act(async () => reportHistoryError(new Error("second")));
    foreground = true;
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Announcement history unavailable: second",
      "error",
      false,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(toastForeground).mockImplementation(() => true);
    vi.clearAllMocks();
  }
});

it("clears a recovered poll failure without clearing a quit failure", async () => {
  vi.useFakeTimers();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockImplementation((action) =>
    action === "quit" ? Promise.reject(new Error("Quit failed.")) : Promise.resolve(),
  );
  vi.mocked(desktopStatus)
    .mockRejectedValueOnce(new Error("Poll failed."))
    .mockResolvedValueOnce([])
    .mockRejectedValue(new Error("Poll failed."));
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain("Poll failed.");
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x", ctrlKey: true, altKey: true })),
    );
    expect(container.textContent).toContain("Quit failed.");
    expect(container.textContent).toContain("Poll failed.");
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(container.textContent).not.toContain("Poll failed.");
    expect(container.textContent).toContain("Quit failed.");
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(toastForeground).toHaveBeenCalledTimes(3);
    expect(toastForeground).toHaveBeenLastCalledWith("Poll failed.", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.useRealTimers();
    vi.mocked(desktopAction).mockRejectedValue(new Error("unavailable"));
    vi.mocked(desktopStatus).mockReset().mockResolvedValue([]);
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("reports only new desktop warnings and allows a warning after it clears", async () => {
  let connectionChanged!: (connection: Connection) => void;
  setRemoteMode(true);
  vi.useFakeTimers();
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(desktopStatus)
    .mockResolvedValueOnce(["Warning A", "Warning B", "Local network access is enabled."])
    .mockResolvedValueOnce(["Warning B", "Warning C"])
    .mockResolvedValueOnce(["Warning B"])
    .mockResolvedValueOnce(["Warning A", "Warning B"]);
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection) => {
    connectionChanged = connection;
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain("Warning A");
    expect(container.textContent).toContain("Warning B");
    expect(container.textContent).toContain("Local network access is enabled.");
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(750));
    expect(vi.mocked(toastForeground).mock.calls).toEqual([
      ["Warning A", "warning"],
      ["Warning B", "warning"],
      ["Local network access is enabled.", "warning"],
      ["Warning C", "warning"],
      ["Warning A", "warning"],
    ]);
    expect(container.textContent).toContain("Warning A");
    expect(container.textContent).toContain("Warning B");
    expect(container.textContent).not.toContain("Warning C");
    expect(container.textContent).not.toContain("Local network access is enabled.");
    setRemoteMode(false);
    vi.mocked(loadLocalNetwork).mockResolvedValueOnce({
      preference: { enabled: true, port: 4771 },
      active: true,
      urls: [],
      connected: 0,
    });
    vi.mocked(desktopStatus).mockResolvedValue(["Local network access is enabled."]);
    await act(async () => connectionChanged("connected"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(container.textContent?.match(/Local network access is enabled\./g)).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    setRemoteMode(false);
    vi.mocked(desktopStatus).mockReset().mockResolvedValue([]);
    vi.mocked(loadLocalNetwork).mockReset();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("presents a current warning when the app returns to the foreground", async () => {
  vi.useFakeTimers();
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(desktopStatus)
    .mockResolvedValueOnce(["Resolved while away", "Still active"])
    .mockResolvedValue(["Still active"]);
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(false);
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(vi.mocked(toastForeground).mock.calls).toEqual([
      ["Resolved while away", "warning"],
      ["Still active", "warning"],
      ["Still active", "warning"],
    ]);
    expect(container.textContent).not.toContain("Resolved while away");
    expect(container.textContent).toContain("Still active");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.mocked(desktopStatus).mockReset().mockResolvedValue([]);
    vi.mocked(toastForeground).mockReset();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("shows a generation sound stop failure as a Toast and non-live detail", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted",
    draft: "",
  });
  let receive!: (event: ConversationEvent) => void;
  const invoke = vi.fn(async (_command: string, args?: Record<string, unknown>) => {
    if (args?.theme === null) throw new Error("worker unavailable");
  });
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(connectFeedback).mockImplementation((_report, connection) => {
    if (!connection) throw new Error("Missing typing connection handler");
    connection("2");
    return () => {};
  });
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    receive = conversation;
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const session = {
    sessionId: "id",
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    status: "ready" as const,
    idle: false,
    activity: "streaming" as const,
    entries: [],
    inputs: [],
    diagnostics: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => receive({ type: "conversation-state", session }));
    await act(async () =>
      receive({ type: "conversation-state", session: { ...session, activity: "waiting" } }),
    );
    const message = "Cannot stop generation sound: worker unavailable";
    expect(container.textContent).toContain(message);
    expect(
      [...container.querySelectorAll('[role="alert"]')].some((item) =>
        item.textContent?.includes(message),
      ),
    ).toBe(false);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(message, "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(window, "__TAURI__");
    vi.mocked(loadConversationSelection).mockResolvedValue(null);
    vi.clearAllMocks();
  }
});

it("keeps completion activity without duplicating native event speech", async () => {
  let receive!: (event: ConversationEvent) => void;
  const notify = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    receive = conversation;
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const session = {
      sessionId: "id",
      name: "Example",
      cwd: "C:\\project",
      status: "ready" as const,
      idle: false,
      entries: [],
      inputs: [],
      diagnostics: [],
    };
    await act(async () => {
      receive({ type: "conversation-state", session });
      receive({
        type: "conversation-state",
        session: { ...session, idle: true, responseOutcome: { id: "one", status: "finished" } },
      });
    });
    expect(container.textContent).toContain("Session Example: Response finished.");
    expect(notify).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focused.mockRestore();
    vi.clearAllMocks();
  }
});
