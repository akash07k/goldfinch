// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "./test-support/unavailable";
import {
  defaultSettings,
  type ConversationEvent,
  type DebugActionResult,
  type FoundationStateEvent,
  type SessionDiscovery,
  type Settings,
} from "contracts";
import App from "./App";
import { saveComposerSendKey, saveDebug, subscribeFoundation } from "./platform/foundation";
import type { Connection } from "./platform/foundation";
import { loadConversationSelection } from "./conversation/conversation";
import { toastForeground } from "./feedback/foreground-toast";
import { saveSessionRoots } from "./sessions/navigation/session-discovery";
import { savePiProfile } from "./settings/settings-api";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
}));
vi.mock("./platform/platform", () => ({
  desktopAction: vi.fn().mockRejectedValue(new Error("unavailable")),
  desktopStatus: vi.fn(),
  hasDesktop: () => false,
  chooseWorkingDirectory: vi.fn(),
}));
vi.mock("./conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn().mockResolvedValue([]),
  openConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("./feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./questions/question-recovery-api", () => ({
  loadQuestionRecovery: vi.fn().mockResolvedValue({ records: [], unreadable: 0 }),
  dismissQuestionRecovery: vi.fn(),
}));
vi.mock("./feedback/remote-sounds", () => {
  const play = vi.fn().mockResolvedValue(undefined);
  return { createRemoteSoundPlayer: () => ({ play, close: vi.fn(), enable: play }) };
});
vi.mock("./sessions/navigation/session-discovery", () => ({
  saveSessionRoots: vi.fn(),
  renameSession: vi.fn(),
}));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  loadPiProfile: vi.fn().mockResolvedValue({
    choice: { kind: "shared" },
    activeDirectory: "C:\\profile",
    environmentOverride: false,
    pendingRestart: false,
  }),
  saveAccessibility: vi.fn(),
  savePiProfile: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "",
};
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it.each(["saved", "changed"] as const)(
  "handles a Pi profile response when its selection was %s",
  async (result) => {
    let emit!: (event: ConversationEvent) => void;
    vi.mocked(loadConversationSelection).mockResolvedValue(null);
    vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
      if (!conversation) throw new Error("Missing conversation subscriber");
      emit = conversation;
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
      connection("connected");
      return () => {};
    });
    vi.mocked(savePiProfile).mockResolvedValueOnce({
      choice: { kind: result === "saved" ? "managed" : "shared" },
      activeDirectory: "C:\\profile",
      environmentOverride: false,
      pendingRestart: result === "saved",
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<App />));
      await act(async () => emit({ type: "conversation-state", session: null }));
      const settings = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Settings",
      );
      if (!settings) throw new Error("Missing Settings action");
      await act(async () => settings.click());
      const select = document.querySelector<HTMLSelectElement>("#pi-profile");
      const save = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Save pi profile",
      );
      if (!select || !save) throw new Error("Missing profile controls");
      await act(async () => {
        select.value = "managed";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => save.click());
      expect(savePiProfile).toHaveBeenCalledWith({ kind: "managed" });
      expect(select.value).toBe("managed");
      if (result === "saved") {
        expect(unavailable(save)).toBe(true);
      } else {
        expect(toastForeground).toHaveBeenCalledWith(
          expect.stringContaining("The Pi profile changed while saving"),
          "error",
        );
        expect(unavailable(save)).toBe(false);
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("connects session storage controls and discovery errors to the application", async () => {
  let discovery!: (event: SessionDiscovery) => void;
  let invalid!: () => void;
  vi.mocked(subscribeFoundation).mockImplementation(
    (state, connection, _error, _conversation, _invalidConversation, onDiscovery, onInvalid) => {
      if (!onDiscovery || !onInvalid) throw new Error("Missing discovery subscriber");
      discovery = onDiscovery;
      invalid = onInvalid;
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
      connection("connected");
      return () => {};
    },
  );
  vi.mocked(saveSessionRoots).mockResolvedValue({
    ...defaultSettings,
    sessionRoots: ["C:\\sessions"],
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  expect(container.querySelector("h2")).toBeNull();
  const shortcut = new KeyboardEvent("keydown", {
    key: "0",
    code: "Digit0",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(shortcut);
  expect(shortcut.defaultPrevented).toBe(true);
  const settings = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Settings",
  );
  if (!settings) throw new Error("Missing Settings action");
  await act(async () => settings.click());
  const textarea = document.querySelector<HTMLTextAreaElement>("#session-roots");
  const button = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Save session storage"),
  );
  if (!textarea || !button) throw new Error("Missing session storage controls");
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Cannot edit textarea");
  await act(async () => {
    descriptor.set?.call(textarea, "C:\\sessions");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button.click());
  expect(saveSessionRoots).toHaveBeenCalledWith(["C:\\sessions"]);
  expect(textarea.value).toBe("C:\\sessions");
  const close = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Close",
  );
  if (!close) throw new Error("Missing close action");
  await act(async () => close.click());
  await act(async () => invalid());
  expect(container.textContent).toContain("Received invalid session discovery state.");
  await act(async () =>
    discovery({
      type: "session-discovery",
      directories: [],
      errors: [{ path: "C:\\broken", kind: "storage-root", message: "Cannot read storage." }],
    }),
  );
  expect(container.textContent).not.toContain("Received invalid session discovery state.");
  expect(container.textContent).toContain("C:\\broken");
  await act(async () => root.unmount());
  container.remove();
});

it("renders ordered events and reports a malformed stream until a new snapshot arrives", async () => {
  let emit!: (event: ConversationEvent) => void;
  let invalid!: () => void;
  let connectionChanged!: (connection: Connection) => void;
  const close = vi.fn();
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);

  vi.mocked(subscribeFoundation).mockImplementation(
    (_state, connection, _error, conversation, invalidConversation) => {
      connection("connected");
      if (!conversation || !invalidConversation) throw new Error("Missing conversation subscriber");
      emit = conversation;
      invalid = invalidConversation;
      connectionChanged = connection;
      return close;
    },
  );
  const liveEvent = (value: Record<string, unknown> & { type: string }): ConversationEvent => ({
    type: "conversation-event",
    sessionId: "session",
    messageId: "live",
    event: value,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  const snapshot: ConversationEvent = {
    type: "conversation-state",
    session: {
      sessionId: "session",
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      status: "ready",
      idle: false,
      inputs: [],
      diagnostics: [],
      entries: [
        {
          id: "history",
          entry: { type: "message", message: { role: "user", content: "Question" } },
        },
      ],
    },
  };
  await act(async () => emit(snapshot));
  expect(container.querySelector("#conversation-title")?.tagName).toBe("P");
  expect([...container.querySelectorAll("h2")].map((item) => item.textContent)).toEqual([
    "Sessions",
    "You",
  ]);
  expect(container.textContent).toContain("Question");
  await act(async () =>
    emit(
      liveEvent({
        type: "message_start",
        message: { role: "assistant", content: [{ type: "text", text: "Partial" }] },
      }),
    ),
  );
  expect(container.textContent).toContain("Partial");
  await act(async () =>
    emit(
      liveEvent({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 4, delta: "bad" },
      }),
    ),
  );
  expect(container.textContent).toContain("Transcript unavailable:");
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringContaining("Transcript unavailable:"),
    "error",
  );
  expect(container.textContent).not.toContain("Partial");
  await act(async () =>
    emit(
      liveEvent({
        type: "message_start",
        message: { role: "assistant", content: [{ type: "text", text: "Ignored" }] },
      }),
    ),
  );
  expect(container.textContent).not.toContain("Ignored");
  await act(async () => emit(snapshot));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Question");
  await act(async () => invalid());
  expect(container.textContent).not.toContain("Question");
  const reconnect = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Reconnect transcript"),
  );
  if (!reconnect) throw new Error("Reconnect button not found");
  await act(async () => reconnect.click());
  expect(close).toHaveBeenCalledOnce();
  expect(vi.mocked(subscribeFoundation)).toHaveBeenCalledTimes(2);
  await act(async () => emit(snapshot));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Question");
  if (!snapshot.session) throw new Error("Missing session fixture");
  const toolSnapshot: ConversationEvent = {
    ...snapshot,
    session: {
      ...snapshot.session,
      entries: [
        ...snapshot.session.entries,
        {
          id: "assistant",
          entry: {
            type: "message",
            message: {
              role: "assistant",
              content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }],
            },
          },
        },
      ],
    },
  };
  await act(async () => emit(toolSnapshot));
  const toolStart = {
    type: "tool_execution_start",
    toolCallId: "call",
    toolName: "read",
    args: {},
  };
  await act(async () => emit(liveEvent(toolStart)));
  expect(container.textContent).toContain("Running: read");
  await act(async () => emit(liveEvent({ type: "agent_end", willRetry: true })));
  expect(container.textContent).toContain("Running: read");
  await act(async () => connectionChanged("reconnecting"));
  expect(container.textContent).toContain("Outcome unknown: read");
  await act(async () => emit(toolSnapshot));
  expect(container.textContent).toContain("Outcome unknown: read");
  await act(async () => emit(liveEvent(toolStart)));
  vi.useFakeTimers();
  await act(async () => emit(liveEvent({ type: "agent_settled", aborted: true })));
  expect(container.textContent).toContain("Outcome unknown: read");
  const toolSession = toolSnapshot.session;
  if (!toolSession) throw new Error("Missing session fixture");
  await act(async () =>
    emit({
      ...toolSnapshot,
      session: {
        ...toolSession,
        idle: true,
        responseOutcome: { id: "stopped", status: "stopped" },
      },
    }),
  );
  const activity = () => [...container.querySelectorAll("p")].map((p) => p.textContent).join("");
  expect(activity()).toContain("Response stopped.");
  await act(async () =>
    emit({ type: "conversation-event", sessionId: "background", event: { type: "agent_start" } }),
  );
  expect(activity()).toContain("Response stopped.");
  await act(async () => vi.advanceTimersByTime(6000));
  expect(activity()).not.toContain("Response stopped.");
  vi.useRealTimers();
  await act(async () => emit(snapshot));
  await act(async () =>
    emit(liveEvent({ type: "message_start", message: { role: "assistant", content: [] } })),
  );
  await act(async () =>
    emit(
      liveEvent({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
        contentBlock: { type: "thinking", thinking: "Plan" },
      }),
    ),
  );
  const transcript = container.querySelector('[aria-label="Conversation transcript"]');
  expect(transcript?.textContent).toContain("Thinking");
  await act(async () => connectionChanged("reconnecting"));
  expect(transcript?.textContent).toContain("Reasoning");
  expect(transcript?.textContent).not.toContain("Thinking");
  await act(async () => root.unmount());
  container.remove();
});

it("keeps a newer settings snapshot when a preference save response arrives late", async () => {
  let stateEvent!: (state: FoundationStateEvent) => void;
  let emit!: (event: ConversationEvent) => void;
  let finish!: (settings: Settings) => void;
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(saveComposerSendKey).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    stateEvent = state;
    emit = conversation;
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  expect(container.textContent).not.toContain("Ready. Version");
  expect(container.textContent).not.toContain("Version 1");
  await act(async () => emit({ type: "conversation-state", session: null }));
  const settings = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Settings",
  );
  if (!settings) throw new Error("Missing Settings action");
  await act(async () => settings.click());
  const select = document.querySelector<HTMLSelectElement>("#settings-send-key");
  const save = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Save composer",
  );
  const debug = document.querySelector<HTMLInputElement>("#settings-debug");
  if (!select || !save || !debug) throw new Error("Missing settings controls");
  await act(async () => {
    select.value = "ctrl-enter";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => save.click());
  expect(vi.mocked(saveComposerSendKey).mock.calls.at(-1)?.[0]).toBe("ctrl-enter");
  await act(async () =>
    stateEvent({
      type: "foundation-state",
      appVersion: "1",
      settings: { ...defaultSettings, logging: { debug: true } },
    }),
  );
  await act(async () => finish({ ...defaultSettings, composer: { sendKey: "ctrl-enter" } }));
  expect(debug.checked).toBe(true);
  await act(async () =>
    stateEvent({
      type: "foundation-state",
      appVersion: "1",
      settings: {
        ...defaultSettings,
        logging: { debug: true },
        composer: { sendKey: "ctrl-enter" },
      },
    }),
  );
  expect(select.value).toBe("ctrl-enter");
  await act(async () => root.unmount());
  container.remove();
});

it.each(["before-shortcut", "before-debug", "no-snapshot"] as const)(
  "keeps both saved preferences with an intervening snapshot %s",
  async (order) => {
    let emit!: (event: ConversationEvent) => void;
    let stateEvent!: (state: FoundationStateEvent) => void;
    let finishDebug!: (result: DebugActionResult) => void;
    let finishShortcut!: (settings: Settings) => void;
    vi.mocked(loadConversationSelection).mockResolvedValue(null);
    vi.mocked(saveDebug).mockReturnValue(new Promise((resolve) => (finishDebug = resolve)));
    vi.mocked(saveComposerSendKey).mockReturnValue(
      new Promise((resolve) => (finishShortcut = resolve)),
    );
    vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
      if (!conversation) throw new Error("Missing conversation subscriber");
      emit = conversation;
      stateEvent = state;
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
      connection("connected");
      return () => {};
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<App />));
    await act(async () => emit({ type: "conversation-state", session: null }));
    const settings = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Settings",
    );
    if (!settings) throw new Error("Missing Settings action");
    await act(async () => settings.click());
    const debug = document.querySelector<HTMLInputElement>("#settings-debug");
    const select = document.querySelector<HTMLSelectElement>("#settings-send-key");
    const saveAll = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Save all",
    );
    if (!debug || !select || !saveAll) throw new Error("Missing settings controls");
    await act(async () => debug.click());
    await act(async () => {
      select.value = "ctrl-enter";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => saveAll.click());
    expect(vi.mocked(saveComposerSendKey).mock.calls.at(-1)?.[0]).toBe("ctrl-enter");
    expect(unavailable(debug)).toBe(true);
    const debugResult: DebugActionResult = {
      settings: { ...defaultSettings, logging: { debug: true } },
      nativeLogLevel: "sent",
    };
    const shortcutResult: Settings = {
      ...defaultSettings,
      logging: { debug: true },
      composer: { sendKey: "ctrl-enter" },
    };
    if (order === "before-shortcut") {
      await act(async () =>
        stateEvent({ type: "foundation-state", appVersion: "1", settings: shortcutResult }),
      );
    }
    await act(async () => finishShortcut(shortcutResult));
    expect(saveDebug).toHaveBeenCalledWith(true);
    if (order === "before-debug") {
      await act(async () =>
        stateEvent({ type: "foundation-state", appVersion: "1", settings: shortcutResult }),
      );
    }
    await act(async () => finishDebug(debugResult));
    expect(debug.checked).toBe(true);
    expect(select.value).toBe("ctrl-enter");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Settings saved.", "success");
    await act(async () => root.unmount());
    container.remove();
  },
);

it("uses one Toast for current extension notices and ignores stale sessions", async () => {
  let emit!: (event: ConversationEvent) => void;
  const notify = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    emit = conversation;
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: true,
    entries: [],
    inputs: [],
    diagnostics: [],
  };
  await act(async () => emit({ type: "conversation-state", session }));
  await act(async () =>
    emit({ type: "conversation-notice", sessionId: "old", message: "Old", level: "info" }),
  );
  await act(async () =>
    emit({
      type: "conversation-notice",
      sessionId: "session",
      message: "Notice",
      level: "warning",
    }),
  );
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Notice", "warning");
  expect(notify).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Notice");
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const diagnostics = [{ type: "error" as const, message: "Hidden error" }];
  await act(async () =>
    emit({ type: "conversation-state", session: { ...session, diagnostics: [...diagnostics] } }),
  );
  expect(container.textContent).toContain("Hidden error");
  expect(notify).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  focused.mockReturnValue(false);
  diagnostics.push({ type: "error", message: "Unfocused error" });
  await act(async () =>
    emit({ type: "conversation-state", session: { ...session, diagnostics: [...diagnostics] } }),
  );
  expect(container.textContent).toContain("Unfocused error");
  expect(notify).not.toHaveBeenCalled();
  focused.mockReturnValue(true);
  diagnostics.push({ type: "error", message: "Foreground error" });
  await act(async () =>
    emit({ type: "conversation-state", session: { ...session, diagnostics: [...diagnostics] } }),
  );
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Untitled session: Foreground error");
  expect(vi.mocked(toastForeground).mock.calls).toEqual([["Notice", "warning"]]);
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(document, "ariaNotify");
  focused.mockRestore();
  visibility.mockRestore();
});

it("opens a background input only after its session becomes selected", async () => {
  let emit!: (event: ConversationEvent) => void;
  const notify = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    emit = conversation;
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    status: "ready" as const,
    idle: true,
    entries: [],
    inputs: [],
    diagnostics: [],
  };
  await act(async () => emit({ type: "conversation-state", session }));
  const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
  if (!editor) throw new Error("Missing editor");
  editor.focus();
  await act(async () =>
    emit({
      type: "conversation-state",
      session,
      background: [
        {
          sessionId: "other",
          name: "Background",
          cwd: session.cwd,
          status: "ready",
          idle: false,
          waiting: true,
          inputs: [
            { id: "request", sessionId: "other", method: "input", title: "Background input" },
          ],
          diagnostics: [{ type: "error", message: "Background error" }],
        },
      ],
    }),
  );
  expect(document.body.textContent).not.toContain("Background input");
  expect(container.textContent).toContain("Background error");
  expect(container.querySelector("#background-errors-title")?.tagName).toBe("P");
  expect(document.activeElement).toBe(editor);
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Background: Input requested.",
    "Session Background: Background error",
  ]);
  expect(toastForeground).not.toHaveBeenCalled();
  await act(async () =>
    emit({
      type: "conversation-state",
      session: {
        ...session,
        sessionId: "other",
        idle: false,
        diagnostics: [{ type: "error", message: "Background error" }],
        inputs: [{ sessionId: "other", id: "request", method: "input", title: "Background input" }],
      },
    }),
  );
  expect(document.body.textContent).toContain("Background input");
  expect(container.textContent).toContain("Background error");
  expect(toastForeground).not.toHaveBeenCalled();
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Background: Input requested.",
    "Session Background: Background error",
  ]);
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(document, "ariaNotify");
  focused.mockRestore();
});
