// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../../test-support/draft-root";
import { openNewWorkspaceSession } from "../../test-support/new-session";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
} from "../../conversation/conversation";
import {
  ConversationView,
  type ConversationNavigationControl,
} from "../../conversation/conversation-view";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import * as notifications from "../../notifications/notification-client";
import { chooseAttachments, chooseWorkingDirectory } from "../../platform/platform";
import { setRemoteController, setRemoteMode } from "../../platform/http";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { useNewSession } from "./new-session";
import { renameSession } from "./session-discovery";
import { loadQuestionRecovery } from "../../questions/question-recovery-api";

vi.mock("../../conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../../platform/platform", () => ({
  chooseWorkingDirectory: vi.fn(),
  chooseAttachments: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../questions/question-recovery-api", () => ({
  loadQuestionRecovery: vi.fn(),
  dismissQuestionRecovery: vi.fn(),
}));
vi.mock("./session-discovery", () => ({
  renameSession: vi.fn().mockResolvedValue({ ok: true }),
  saveSessionRoots: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\first",
  sessionFile: "C:\\sessions\\first.jsonl",
  persistence: "persisted" as const,
  draft: "unsent draft",
};
const next = { ...selection, cwd: "C:\\new", sessionFile: "C:\\sessions\\new.jsonl", draft: "" };
const session = {
  sessionId: "first",
  sessionFile: selection.sessionFile,
  cwd: selection.cwd,
  status: "ready" as const,
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;
const navigation = createRef<ConversationNavigationControl>();

beforeEach(() => {
  vi.mocked(loadQuestionRecovery).mockResolvedValue({ records: [], unreadable: 0 });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  document.body.removeAttribute("tabindex");
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

async function setup(withTree = false, chat = false) {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "new" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  const discovery = withTree
    ? {
        type: "session-discovery" as const,
        directories: [
          {
            cwd: selection.cwd,
            sessions: [
              {
                id: "first",
                path: selection.sessionFile,
                cwd: selection.cwd,
                name: "First",
                firstMessage: "",
                modified: "2026-01-01T00:00:00.000Z",
                messageCount: 1,
              },
            ],
            today: [],
            yesterday: [],
            last7Days: [],
            last15Days: [],
            last30Days: [],
          },
        ],
        errors: [],
      }
    : undefined;
  await act(async () =>
    root?.render(
      <ConversationView
        session={chat ? { ...session, kind: "chat" } : session}
        connected
        discovery={discovery}
        navigationControlRef={navigation}
      />,
    ),
  );
  await vi.waitFor(() => expect(container?.querySelector("textarea")).not.toBeNull());
  await act(async () =>
    container?.querySelector<HTMLButtonElement>("#sessions-disclosure")?.click(),
  );
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

async function click(name: string) {
  if (name === "New workspace session") {
    if (!container) throw new Error("Missing conversation");
    await openNewWorkspaceSession(container);
    return;
  }
  await act(async () => button(name).click());
}

it("keeps session search available without a session toolbar", async () => {
  await setup(true);
  const toolbar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="Session actions"]',
  );
  expect(toolbar).toBeNull();
  await act(async () =>
    container?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(document.activeElement).toBe(document.getElementById("search-sessions"));
});

it("starts a chat without opening a folder picker", async () => {
  await setup();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "Keep this draft",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await act(async () => expect(navigation.current?.newChat()).toBe(true));
  expect(openConversation).toHaveBeenCalledWith({ chat: true });
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
  expect(root?.store.load(selection.sessionFile)?.draft).toBe("Keep this draft");
  expect(container?.querySelectorAll('[role="tab"]')).toHaveLength(2);
});

it("allows browsing without creating until Start and preserves the existing text", async () => {
  await setup();
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\first\\note.txt", size: 12, sizeError: null },
  ]);
  await click("Attach files");
  await click("New workspace session");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(selection.cwd);
  vi.mocked(chooseWorkingDirectory).mockResolvedValueOnce(null).mockResolvedValueOnce(next.cwd);
  await click("Browse...");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(selection.cwd);
  await click("Browse...");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(next.cwd);
  expect(openConversation).not.toHaveBeenCalled();
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await click("Start");
  expect(openConversation).toHaveBeenCalledWith({ cwd: next.cwd });
  expect([...container!.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
    "first.jsonl",
    "new.jsonl",
  ]);
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  await click("Open unsent draft");
  expect(container?.querySelector("textarea")?.value).toBe(selection.draft);
  expect(container?.textContent).toContain("note.txt");
});

it("requires choosing a workspace when starting from a chat", async () => {
  await setup(false, true);
  await click("New workspace session");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "No working directory selected.",
  );
  expect(document.activeElement).toBe(button("Browse..."));
  expect(unavailable(button("Start"))).toBe(true);
  vi.mocked(chooseWorkingDirectory).mockResolvedValue(next.cwd);
  await click("Browse...");
  expect(unavailable(button("Start"))).toBe(false);
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await click("Start");
  expect(openConversation).toHaveBeenCalledWith({ cwd: next.cwd });
});

it("starts a named session in the current directory without the chooser", async () => {
  await setup();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "/new A new conversation",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(openConversation).toHaveBeenCalledWith({
      cwd: selection.cwd,
      name: "A new conversation",
    }),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
  expect(root?.store.load(selection.sessionFile)?.draft).toBe("");
});

it("reports a named session that cannot be opened", async () => {
  await setup();
  vi.mocked(openConversation).mockRejectedValueOnce(new Error("Cannot open session."));
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "/new Example name",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(toastForeground).toHaveBeenCalledWith("Cannot open session.", "error"),
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each(["name", "rename"])("applies /%s with a multiword name directly", async (command) => {
  await setup();
  vi.mocked(renameSession).mockResolvedValue({ ok: true });
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      `/${command} Example name`,
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(renameSession).toHaveBeenCalledWith({
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    name: "Example name",
  });
  expect(editor.value).toBe("");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("keeps the rename command when saving the name fails", async () => {
  await setup();
  vi.mocked(renameSession).mockRejectedValueOnce(new Error("Cannot rename session."));
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "/rename Example name",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(editor.value).toBe("/rename Example name");
  expect(container?.textContent).toContain("Cannot rename session.");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("opens a new session using a directory entered for the remote backend", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  await setup();
  await click("New workspace session");
  const input = document.querySelector<HTMLInputElement>("#backend-working-directory");
  expect(input).not.toBeNull();
  expect(document.activeElement).toBe(input);
  const description = input!.getAttribute("aria-describedby") ?? "";
  expect(document.getElementById(description)?.textContent).toBe(
    "Use a path on the selected backend, not this computer.",
  );
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", "/srv/project", input);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await click("Start");
  expect(openConversation).toHaveBeenCalledWith({ cwd: "/srv/project" });
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
});

it("starts with an empty backend directory when opening a workspace from a chat", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  await setup(false, true);
  await click("New workspace session");
  const input = document.querySelector<HTMLInputElement>("#backend-working-directory")!;
  expect(input.value).toBe("");
  expect(document.activeElement).toBe(input);
  expect(unavailable(button("Start"))).toBe(true);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", "/srv/project", input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await click("Start");
  expect(openConversation).toHaveBeenCalledWith({ cwd: "/srv/project" });
});

it("allows entering a remote backend directory for the first session", async () => {
  setRemoteMode(true);
  const switchSession = vi.fn().mockResolvedValue(true);
  function FirstSession() {
    const newSession = useNewSession({
      selection: undefined,
      sessionId: undefined,
      isChat: false,
      canSwitch: true,
      switchSession,
    });
    return (
      <>
        <button type="button" onClick={newSession.show}>
          First session
        </button>
        {newSession.dialog}
      </>
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<FirstSession />));
  await click("First session");
  const input = document.querySelector<HTMLInputElement>("#backend-working-directory")!;
  expect(unavailable(button("Start"))).toBe(true);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", "/srv/first", input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Start");
  expect(switchSession).toHaveBeenCalledWith({ cwd: "/srv/first" });
});

it("opens the directory choice for a first local session with Alt+N", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(chooseWorkingDirectory).mockResolvedValue("C:\\first");
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "new" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<ConversationView session={null} connected />));
  const shortcut = new KeyboardEvent("keydown", {
    key: "n",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => container?.dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "No working directory selected.",
  );
  expect(document.activeElement).toBe(button("Browse..."));
  expect(unavailable(button("Start"))).toBe(true);
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
  const press = async (key: string) => {
    const event = new KeyboardEvent("keydown", {
      key,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "getModifierState", { value: () => false });
    await act(async () => document.activeElement?.dispatchEvent(event));
    return event;
  };
  await press("s");
  expect(openConversation).not.toHaveBeenCalled();
  expect((await press("b")).defaultPrevented).toBe(true);
  expect(unavailable(button("Start"))).toBe(false);
  expect(openConversation).not.toHaveBeenCalled();
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  expect((await press("s")).defaultPrevented).toBe(true);
  expect(openConversation).toHaveBeenCalledWith({ cwd: "C:\\first" });
});

it("cancels the dialog and reports a picker error without changing the session", async () => {
  const record = vi.spyOn(notifications, "recordFrontendNotification").mockImplementation(() => {});
  await setup();
  const trigger = container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!;
  trigger.focus();
  await click("New workspace session");
  vi.mocked(chooseWorkingDirectory).mockRejectedValueOnce(new Error("Picker unavailable"));
  await click("Browse...");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Picker unavailable");
  expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Cannot choose a working directory: Picker unavailable",
    "error",
  );
  expect(record).toHaveBeenCalledExactlyOnceWith(
    "error",
    "Cannot choose a working directory: Picker unavailable",
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(selection.cwd);
  await click("Cancel");
  expect(openConversation).not.toHaveBeenCalled();
  expect(container?.querySelector("textarea")?.value).toBe(selection.draft);
  expect(document.activeElement).toBe(trigger);
});

it.each(["selected", "canceled", "failed"] as const)(
  "restores dialog focus when the folder picker is %s",
  async (outcome) => {
    let finish!: (value: string | null) => void;
    let fail!: (reason: Error) => void;
    vi.mocked(chooseWorkingDirectory).mockReturnValueOnce(
      new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
    );
    await setup();
    await click("New workspace session");
    const browse = button("Browse...");
    browse.focus();
    await click("Browse...");
    expect(unavailable(browse)).toBe(true);
    document.body.tabIndex = -1;
    document.body.focus();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      if (outcome === "failed") fail(new Error("Picker unavailable"));
      else finish(outcome === "selected" ? next.cwd : null);
    });
    document.body.removeAttribute("tabindex");
    expect(document.activeElement).toBe(button("Cancel"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      outcome === "selected" ? next.cwd : selection.cwd,
    );
    if (outcome === "failed")
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        "Picker unavailable",
      );
    expect(openConversation).not.toHaveBeenCalled();
  },
);

it("does not restore focus to a dialog canceled while its picker is pending", async () => {
  let finish!: (value: string | null) => void;
  vi.mocked(chooseWorkingDirectory).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  await setup();
  const trigger = container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!;
  trigger.focus();
  await click("New workspace session");
  await click("Browse...");
  await click("Cancel");
  await act(async () => finish(next.cwd));
  expect(document.activeElement).toBe(trigger);
  expect(openConversation).not.toHaveBeenCalled();
});

it("does not move focus changed while the folder picker is pending", async () => {
  let finish!: (value: string | null) => void;
  vi.mocked(chooseWorkingDirectory).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  await setup();
  await click("New workspace session");
  await click("Browse...");
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("Missing new-session dialog");
  dialog.tabIndex = -1;
  dialog.focus();
  await act(async () => finish(null));
  expect(document.activeElement).toBe(dialog);
});

it("keeps dialog focus after the picker returns during a disconnection", async () => {
  let finish!: (value: string | null) => void;
  vi.mocked(chooseWorkingDirectory).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  await setup();
  await click("New workspace session");
  await click("Browse...");
  await act(async () => root?.render(<ConversationView session={session} connected={false} />));
  document.body.tabIndex = -1;
  document.body.focus();
  await act(async () => finish(next.cwd));
  document.body.removeAttribute("tabindex");
  expect(document.activeElement).toBe(button("Cancel"));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(selection.cwd);
  expect(openConversation).not.toHaveBeenCalled();
});

it("focuses the new editor after the dialog creates a session", async () => {
  await setup();
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await click("New workspace session");
  await click("Start");
  await act(async () =>
    root?.render(
      <ConversationView
        session={{ ...session, sessionId: "new", sessionFile: next.sessionFile, cwd: next.cwd }}
        connected
      />,
    ),
  );
  expect(document.activeElement).toBe(container?.querySelector("textarea"));
});

it("reports creation failure and leaves the original draft available", async () => {
  await setup();
  vi.mocked(openConversation).mockRejectedValueOnce(new Error("Directory unavailable"));
  await click("New workspace session");
  await click("Start");
  expect(container?.textContent).toContain("Directory unavailable");
  expect(container?.querySelector("textarea")?.value).toBe(selection.draft);
});

it("opens a directory choice before browsing or creating a session", async () => {
  await setup();
  vi.mocked(chooseWorkingDirectory).mockResolvedValueOnce(null).mockResolvedValueOnce(next.cwd);
  await click("New workspace session");
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
  await click("Browse...");
  expect(openConversation).not.toHaveBeenCalled();
  await click("Browse...");
  expect(openConversation).not.toHaveBeenCalled();
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await click("Start");
  expect(openConversation).toHaveBeenCalledWith({ cwd: next.cwd });
});

it("creates in the tree directory even when pin actions are unavailable", async () => {
  await setup(true);
  const item = document.getElementById(`cwd-${encodeURIComponent(selection.cwd)}`);
  if (!item) throw new Error("Missing directory");
  await act(async () =>
    item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
    entry.textContent?.startsWith("New session here"),
  );
  if (!action) throw new Error("Missing directory action");
  vi.mocked(loadConversationSelection).mockResolvedValue(next);
  await act(async () => action.click());
  expect(openConversation).toHaveBeenCalledWith({ cwd: selection.cwd });
});

it("ignores a picker result after another session switch begins", async () => {
  await setup();
  let finish!: (value: string | null) => void;
  vi.mocked(chooseWorkingDirectory).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  await click("New workspace session");
  await click("Browse...");
  await act(async () =>
    root?.render(<ConversationView session={{ ...session, sessionId: "other" }} connected />),
  );
  await act(async () => finish("C:\\stale"));
  expect(openConversation).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith(expect.stringContaining("selection canceled"));
});

it("ignores a pending picker even if Quit is subsequently canceled", async () => {
  await setup();
  let finish!: (value: string | null) => void;
  vi.mocked(chooseWorkingDirectory).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  const dispose = installQuitDraftBridge(vi.fn().mockResolvedValue(undefined));
  try {
    await click("New workspace session");
    await click("Browse...");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    await act(async () => finish(next.cwd));
    expect(openConversation).not.toHaveBeenCalled();
    expect(container?.querySelector("textarea")?.value).toBe(selection.draft);
  } finally {
    dispose();
  }
});

it("does not start a dialog choice captured before a canceled Quit", async () => {
  await setup();
  const dispose = installQuitDraftBridge(vi.fn().mockResolvedValue(undefined));
  try {
    await click("New workspace session");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    await click("Start");
    expect(openConversation).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenCalledWith(
      expect.stringContaining("New session canceled"),
    );
  } finally {
    dispose();
  }
});

it("does not create a session when flushing the originating draft fails", async () => {
  await setup();
  const editor = container!.querySelector("textarea")!;
  vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await act(async () => {
    Reflect.set(HTMLTextAreaElement.prototype, "value", "new unsent text", editor);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("New workspace session");
  await click("Start");
  expect(openConversation).not.toHaveBeenCalled();
  expect(editor.value).toBe("new unsent text");
  expect(container?.textContent).toContain("Disk unavailable");
});
