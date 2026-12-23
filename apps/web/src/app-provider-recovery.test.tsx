// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "./test-support/unavailable";
import { defaultSettings, type ConversationEvent } from "contracts";
import App from "./App";
import {
  loadConversationSelection,
  openConversation,
  sendConversation,
} from "./conversation/conversation";
import { subscribeFoundation, type Connection } from "./platform/foundation";
import { loadProviderSetup, sendProviderAction } from "./settings/providers/provider-api";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
  saveNavigation: vi.fn(),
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
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "session", commands: [] }),
  loadModels: vi.fn().mockResolvedValue({ all: [], scoped: [] }),
  openConversation: vi.fn().mockResolvedValue({ sessionId: "session" }),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn(),
}));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
vi.mock("./feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("opens the requested provider from the login command without signing in", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted",
    draft: "",
  });
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [
      {
        id: "example",
        name: "Example Provider",
        status: { configured: false },
        methods: [{ type: "api_key", name: "API key" }],
      },
    ],
    flow: null,
  });
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    conversation?.({
      type: "conversation-state",
      session: {
        sessionId: "session",
        cwd: "C:\\project",
        sessionFile: "C:\\session.jsonl",
        status: "ready",
        idle: true,
        inputs: [],
        diagnostics: [],
        entries: [],
      },
    });
    return () => {};
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<App />));
    const editor = document.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "/login Example Provider",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.querySelector<HTMLSelectElement>("#provider-selection")?.value).toBe("example");
    expect(editor.value).toBe("");
    expect(sendConversation).not.toHaveBeenCalled();
    expect(
      vi.mocked(sendProviderAction).mock.calls.some(([action]) => action.type === "login"),
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
    vi.mocked(sendProviderAction).mockReset();
    vi.clearAllMocks();
  }
});

it("offers provider setup and an explicit retry while keeping the failed session draft", async () => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "uncertain" as const,
    draft: "Keep me",
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  let emit!: (event: ConversationEvent) => void;
  let setConnection!: (connection: Connection) => void;
  const failed = {
    sessionId: "session",
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "failed" as const,
    idle: true,
    inputs: [],
    diagnostics: [{ type: "error" as const, message: "No models available." }],
    entries: [],
  };
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber.");
    emit = conversation;
    setConnection = connection;
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    conversation({ type: "conversation-state", session: failed });
    return () => {};
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element, [selection]);
  const button = (label: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!found) throw new Error(`Missing ${label}`);
    return found;
  };
  try {
    await act(async () => root.render(<App />));
    const editor = document.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing draft.");
    expect(editor.value).toBe("Keep me");
    expect(unavailable(button("Send"))).toBe(true);
    expect(document.body.textContent).toContain("No models available.");
    button("Open provider setup").focus();
    await act(async () => button("Open provider setup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Provider management");
    await act(async () => button("Close").click());
    expect(document.activeElement).toBe(button("Open provider setup"));
    expect(openConversation).not.toHaveBeenCalled();
    expect(editor.value).toBe("Keep me");
    await act(async () => setConnection("reconnecting"));
    expect(unavailable(button("Open provider setup"))).toBe(true);
    expect(unavailable(button("Retry opening conversation"))).toBe(true);
    await act(async () => setConnection("connected"));
    const save = vi.spyOn(root.storage, "setItem").mockImplementation(() => {
      throw new Error("Cannot save draft.");
    });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "Edited draft",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Retry opening conversation").click());
    expect(document.body.textContent).toContain("Cannot save draft.");
    expect(editor.value).toBe("Edited draft");
    expect(openConversation).not.toHaveBeenCalled();
    save.mockRestore();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "Edited draft again",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Retry opening conversation").click());
    expect(openConversation).toHaveBeenCalledOnce();
    expect(openConversation).toHaveBeenCalledWith({
      cwd: selection.cwd,
      sessionFile: selection.sessionFile,
    });
    await act(async () =>
      emit({
        type: "conversation-state",
        session: { ...failed, status: "ready", diagnostics: [] },
      }),
    );
    expect(document.querySelector<HTMLTextAreaElement>("#conversation-draft")?.value).toBe(
      "Edited draft again",
    );
    expect(sendConversation).not.toHaveBeenCalled();
    expect(root.store.load(selection.sessionFile)?.draft).toBe("Edited draft again");
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.resetAllMocks();
  }
});
