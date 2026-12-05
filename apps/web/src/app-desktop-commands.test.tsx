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

it("shows session statistics and keeps the command if loading fails", async () => {
  configureApp();
  vi.mocked(loadSessionStats).mockResolvedValue({
    ...sessionStatisticsExtras,
    sessionId: "session",
    sessionFile: "C:\\session.jsonl",
    userMessages: 3,
    assistantMessages: 4,
    toolCalls: 2,
    toolResults: 2,
    totalMessages: 9,
    tokens: { input: 5, output: 6, cacheRead: 7, cacheWrite: 8, total: 26 },
    cost: 0.02,
  });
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
    await submit("/session extra");
    expect(container.textContent).toContain("/session takes no arguments.");
    expect(editor.value).toBe("/session extra");
    vi.mocked(loadSessionStats).mockRejectedValueOnce(new Error("Statistics unavailable"));
    await submit("/session");
    expect(container.textContent).toContain("Statistics unavailable");
    expect(editor.value).toBe("/session");
    await submit("/session");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Session statistics");
    expect(dialog?.textContent).toContain("All entries in the session file, including branches");
    expect(dialog?.textContent).toContain("Input tokens (excluding cache)5");
    expect(dialog?.textContent).toContain("Cache-read input tokens7");
    expect(dialog?.textContent).toContain("Cache-write input tokens8");
    expect(dialog?.textContent).toContain("Total tokens26");
    expect(editor.value).toBe("");
    const close = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Close",
    );
    if (!close) throw new Error("Missing Close");
    await act(async () => close.click());
    expect(document.activeElement).toBe(editor);
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows bundled Pi release notes one release at a time and retains failed commands", async () => {
  configureApp();
  vi.mocked(loadPiChangelog).mockResolvedValue(
    "# Changelog\n\n## [1.6.1] - latest\n\n### Added\n\nLatest notes.\n\n## [1.6.0] - earlier\n\nEarlier notes.",
  );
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
    await submit("/changelog extra");
    expect(container.textContent).toContain("/changelog takes no arguments.");
    expect(editor.value).toBe("/changelog extra");
    vi.mocked(loadPiChangelog).mockRejectedValueOnce(new Error("Notes unavailable"));
    await submit("/changelog");
    expect(container.textContent).toContain("Notes unavailable");
    expect(editor.value).toBe("/changelog");
    await submit("/changelog");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Pi release notes");
    expect(dialog?.textContent).toContain("Latest notes.");
    expect(dialog?.textContent).not.toContain("Earlier notes.");
    expect(editor.value).toBe("");
    const select = dialog?.querySelector<HTMLSelectElement>("#pi-release-version");
    if (!select) throw new Error("Missing release selection");
    await act(async () => {
      select.value = "1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(dialog?.textContent).toContain("Earlier notes.");
    const close = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Close",
    );
    if (!close) throw new Error("Missing Close");
    await act(async () => close.click());
    expect(document.activeElement).toBe(editor);
    expect(sendConversation).not.toHaveBeenCalled();
    let resolve!: (value: string) => void;
    vi.mocked(loadPiChangelog).mockReturnValueOnce(new Promise((done) => (resolve = done)));
    await submit("/changelog");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "New draft",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      resolve("## [1.6.1]\nNotes");
    });
    expect(editor.value).toBe("New draft");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("The conversation or draft changed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("runs reload only without arguments and preserves failed or newer drafts", async () => {
  configureApp();
  vi.mocked(reloadConversation)
    .mockRejectedValueOnce(new HttpError("Conversation is busy", 409, "reload-failed"))
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    const change = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        value,
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const submit = async (value: string) =>
      act(async () => {
        change(value);
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await submit("/reload extra");
    expect(container.textContent).toContain("/reload takes no arguments.");
    expect(editor.value).toBe("/reload extra");
    expect(reloadConversation).not.toHaveBeenCalled();
    await submit("/reload");
    expect(container.textContent).toContain("Conversation is busy");
    expect(editor.value).toBe("/reload");
    await submit("/reload");
    expect(container.textContent).toContain("Reload outcome is uncertain");
    expect(editor.value).toBe("/reload");
    await submit("/reload");
    expect(editor.value).toBe("");
    expect(reloadConversation).toHaveBeenLastCalledWith("session");
    let finish!: () => void;
    vi.mocked(reloadConversation).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await submit("/reload");
    await act(async () => {
      change("New draft");
      finish();
    });
    expect(editor.value).toBe("New draft");
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("allows queued messages while compaction runs and preserves a failed command separately", async () => {
  configureApp();
  let reject!: (error: Error) => void;
  vi.mocked(compactConversation).mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  vi.mocked(sendConversation).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    const change = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        value,
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const submit = async (value: string) =>
      act(async () => {
        change(value);
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await submit("/compact Keep key details");
    expect(compactConversation).toHaveBeenCalledWith("session", "Keep key details");
    expect(editor.value).toBe("");
    await submit("Queued message");
    expect(sendConversation).toHaveBeenCalledWith({
      sessionId: "session",
      text: "Queued message",
    });
    await act(async () => change("New draft"));
    await act(async () => reject(new HttpError("Compaction cancelled", 409, "compact-failed")));
    expect(editor.value).toBe("New draft");
    expect(container.textContent).toContain("Compaction cancelled");
    expect(container.textContent).toContain("/compact Keep key details");
    expect(container.textContent).toContain("Copy command");
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const copy = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Copy command",
    );
    if (!copy) throw new Error("Missing recovery copy button");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith("/compact Keep key details");
    const reply = vi.fn().mockResolvedValue(undefined);
    const uninstall = installQuitDraftBridge(reply);
    try {
      await act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
      );
      await vi.waitFor(() =>
        expect(reply).toHaveBeenCalledWith(
          "quit",
          "Resolve the failed compaction command first.",
          [],
        ),
      );
    } finally {
      uninstall();
    }
    const dismiss = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Dismiss failed command",
    );
    if (!dismiss) throw new Error("Missing recovery dismissal");
    await act(async () => dismiss.click());
    expect(container.textContent).not.toContain("Copy command");
    expect(editor.value).toBe("New draft");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("stops a pending compaction and saves its command before quit settles", async () => {
  configureApp();
  let reject!: (error: Error) => void;
  vi.mocked(compactConversation).mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  vi.mocked(stopConversation).mockImplementation(async () => {
    reject(new HttpError("Compaction cancelled", 409, "compact-failed"));
  });
  const reply = vi.fn().mockResolvedValue(undefined);
  const uninstall = installQuitDraftBridge(reply);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "/compact Important",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, []));
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(stopConversation).toHaveBeenCalledWith("session");
    expect(root.store.load("C:\\session.jsonl")?.draft).toBe("/compact Important");
  } finally {
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    uninstall();
    await act(async () => root.unmount());
    container.remove();
  }
});
