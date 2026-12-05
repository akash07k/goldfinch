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
  let connectionChanged!: (connection: Connection) => void;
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
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focused.mockRestore();
    vi.clearAllMocks();
  }
});

it("identifies unavailable remote background speech instead of claiming native feedback is connecting", async () => {
  setRemoteMode(true);
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain(
      "Background speech for the remote backend is unavailable.",
    );
    expect(container.textContent).not.toContain("Connecting desktop feedback");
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

it("explains unavailable foreground speech without claiming native speech is unavailable", async () => {
  Reflect.deleteProperty(document, "ariaNotify");
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue();
  vi.mocked(connectFeedback).mockReturnValue(() => {});
  vi.mocked(subscribeFoundation).mockReturnValue(() => {});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    expect(container.textContent).toContain(
      "Some foreground speech is unavailable because ariaNotify is not supported.",
    );
    expect(container.textContent).toContain("Update your browser or WebView runtime.");
    expect(container.textContent).toContain(
      "Local desktop conversation feedback can still use native speech.",
    );
    Object.defineProperty(document, "ariaNotify", { configurable: true, value: vi.fn() });
    await act(async () => root.render(<App />));
    expect(container.textContent).not.toContain("ariaNotify is not supported");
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
    expect(toastForeground).toHaveBeenCalledWith("Desktop feedback reconnected.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

