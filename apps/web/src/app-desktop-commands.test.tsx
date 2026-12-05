// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { CopyRecovery } from "./platform/copy-recovery";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import App from "./App";
import { subscribeFoundation } from "./platform/foundation";
import {
  compactConversation,
  loadAssistantText,
  loadConversationSelection,
  loadModels,
  loadPiChangelog,
  loadSessionTrust,
  loadSessionStats,
  reloadConversation,
  sendConversation,
  stopConversation,
} from "./conversation/conversation";
import { renameSession } from "./sessions/navigation/session-discovery";
import { desktopAction } from "./platform/platform";
import { installQuitDraftBridge } from "./platform/quit-draft";
import { HttpError } from "./platform/http";
import { sessionStatisticsExtras } from "./test/session-statistics-fixture";

vi.mock("./extensions/extension-editor-api", () => ({
  claimEditorAction: vi.fn(),
  acknowledgeEditorAction: vi.fn(),
}));
vi.mock("../../desktop/src-tauri/bootstrap/local-editor-quit.js", () => ({
  finishLocalEditorQuit: vi.fn().mockResolvedValue(undefined),
}));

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
  compactConversation: vi.fn(),
  loadAssistantText: vi.fn(),
  loadSessionStats: vi.fn(),
  loadPiChangelog: vi.fn(),
  loadSessionTrust: vi.fn(),
  loadConversationSelection: vi.fn(),
  loadModels: vi.fn(),
  loadSessionVisits: vi.fn().mockResolvedValue([]),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "session", commands: [] }),
  reloadConversation: vi.fn(),
  openConversation: vi.fn(),
  saveSessionTrust: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn(),
}));
vi.mock("./sessions/navigation/session-discovery", () => ({
  renameSession: vi.fn().mockResolvedValue({ ok: true }),
  saveSessionRoots: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.clearAllMocks());

function configureApp() {
  vi.mocked(loadModels).mockResolvedValue({ all: [], scoped: [] });
  vi.mocked(loadSessionTrust).mockResolvedValue({
    sessionId: "session",
    cwd: "C:\\project",
    activeTrusted: false,
    saved: null,
  });
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted",
    draft: "",
  });
  vi.mocked(subscribeFoundation).mockImplementation(
    (state, connection, _error, conversation, _invalidConversation, discovery) => {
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
      discovery?.({ type: "session-discovery", directories: [], errors: [] });
      return () => {};
    },
  );
}

it.each([
  ["settings", "Settings"],
  ["hotkeys", "Keyboard shortcuts"],
  ["login", "Provider management"],
  ["logout", "Provider management"],
  ["debug", "Logging and files"],
  ["new", "New session"],
  ["resume", "Search sessions"],
  ["name", "Rename session"],
  ["trust", "Project trust"],
  ["scoped-models", "Model scope"],
])("opens /%s from the composer", async (command, title) => {
  configureApp();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    editor.focus();
    const submit = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          editor,
          value,
        );
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });

    if (command !== "name" && command !== "login") {
      await submit(`/${command} unexpected`);
      expect(editor.value).toBe(`/${command} unexpected`);
      expect(container.textContent).toContain(`/${command} takes no arguments.`);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    }
    await submit(command === "name" ? "/name Example name" : `/${command}`);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(editor.value).toBe("");
    expect(sendConversation).not.toHaveBeenCalled();
    if (command === "resume") {
      expect(document.activeElement?.id).toBe("search-sessions");
      return;
    }
    expect(dialog?.textContent).toContain(title);
    expect(dialog?.contains(document.activeElement)).toBe(true);
    if (command === "debug") expect(document.activeElement?.textContent).toBe("Logging and files");
    if (command === "name") {
      const input = document.querySelector<HTMLInputElement>("#session-name");
      if (!input) throw new Error("Missing session name input");
      expect(input.value).toBe("Example name");
      await act(async () =>
        input.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      expect(renameSession).toHaveBeenCalledWith({
        cwd: "C:\\project",
        sessionFile: "C:\\session.jsonl",
        name: "Example name",
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(editor);
      return;
    }
    const close = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) =>
        button.textContent === (["new", "scoped-models"].includes(command) ? "Cancel" : "Close"),
    );
    if (!close) throw new Error("Missing Close");
    await act(async () => close.click());
    expect(document.activeElement).toBe(editor);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a failed quit command and settles its draft when quit begins", async () => {
  configureApp();
  const reply = vi.fn().mockResolvedValue(undefined);
  const uninstall = installQuitDraftBridge(reply);
  let fails = true;
  vi.mocked(desktopAction).mockImplementation(async (action) => {
    if (action !== "quit" || fails) throw new Error("Desktop unavailable");
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" }));
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    const submit = async () =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          editor,
          "/quit",
        );
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await submit();
    expect(editor.value).toBe("/quit");
    expect(container.textContent).toContain("Desktop unavailable");
    fails = false;
    await submit();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(editor.value).toBe("");
    expect(sendConversation).not.toHaveBeenCalled();
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    expect(editor.readOnly).toBe(false);
  } finally {
    uninstall();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("copies the last assistant text and retains the command on failure", async () => {
  configureApp();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.mocked(loadAssistantText).mockResolvedValue("Assistant reply");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render([<CopyRecovery key="copy" />, <App key="app" />]));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    const submit = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          editor,
          value,
        );
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });

    await submit("/copy extra");
    expect(editor.value).toBe("/copy extra");
    expect(container.textContent).toContain("/copy takes no arguments.");
    expect(loadAssistantText).not.toHaveBeenCalled();
    vi.mocked(loadAssistantText).mockRejectedValueOnce(new Error("No response"));
    await submit("/copy");
    expect(editor.value).toBe("/copy");
    expect(container.textContent).toContain("No response");
    writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await submit("/copy");
    expect(editor.value).toBe("/copy");
    expect(container.textContent).toContain("Clipboard unavailable");
    const recovery = document.querySelector<HTMLTextAreaElement>("#copy-recovery-text");
    expect(recovery?.value).toBe("Assistant reply");
    const close = document.querySelector<HTMLButtonElement>("[data-slot=dialog-close]");
    if (!close) throw new Error("Missing manual copy recovery");
    await act(async () => close.click());
    await submit("/copy");
    expect(writeText).toHaveBeenLastCalledWith("Assistant reply");
    expect(editor.value).toBe("");
    expect(sendConversation).not.toHaveBeenCalled();
    let finish!: (value: string) => void;
    vi.mocked(loadAssistantText).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await submit("/copy");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "New draft",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      finish("Stale response");
    });
    expect(editor.value).toBe("New draft");
    expect(writeText).not.toHaveBeenCalledWith("Stale response");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

