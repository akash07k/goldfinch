// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationSelection, ConversationState } from "contracts";
import {
  exportConversation,
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
  prepareConversationImport,
  sendConversation,
} from "../../conversation/conversation";
import { ConversationView } from "../../conversation/conversation-view";
import { announceForeground } from "../../feedback/foreground-announcement";
import { HttpError } from "../../platform/http";
import { chooseAttachments, chooseSessionFile } from "../../platform/platform";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { memoryStorage } from "../../test-support/memory-storage";
import { openNewWorkspaceSession } from "../../test-support/new-session";
import { frontendDraftsContext } from "./frontend-drafts";
import { createLocalDrafts } from "./local-drafts";

vi.mock("../../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  exportConversation: vi.fn(),
  loadCommandArguments: vi.fn().mockResolvedValue([]),
  loadConversationSelection: vi.fn(),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "one", commands: [] }),
  loadSessionPaths: vi.fn().mockResolvedValue({ items: [], warnings: [] }),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  prepareConversationImport: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../../platform/platform", () => ({
  chooseAttachments: vi.fn(),
  chooseSessionFile: vi.fn(),
  chooseWorkingDirectory: vi.fn(),
  clipboardFiles: vi.fn(),
  hasDesktop: () => true,
}));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function renderWithDraft(
  root: Root,
  session: ConversationState["session"],
  selection: ConversationSelection,
) {
  const drafts = createLocalDrafts(memoryStorage(), "backend", "frontend");
  drafts.save(selection);
  await act(async () =>
    root.render(
      <frontendDraftsContext.Provider value={{ store: drafts, restorable: true }}>
        <ConversationView session={session} connected />
      </frontendDraftsContext.Provider>,
    ),
  );
  return drafts;
}

it("keeps background attachments registered for Quit when selection is cleared", async () => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted" as const,
    draft: "unsent",
  };
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection)
    .mockResolvedValueOnce(selection)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockRejectedValue(new Error("Cannot switch"));
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\one.txt", size: 10, sizeError: null },
  ]);
  const reply = vi.fn().mockResolvedValue(undefined);
  const removeBridge = installQuitDraftBridge(reply);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (label: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  };
  try {
    const drafts = await renderWithDraft(root, session, selection);
    await vi.waitFor(() => expect(container.textContent).toContain("Attach files"));
    await act(async () => button("Attach files").click());
    await vi.waitFor(() => expect(container.textContent).toContain("one.txt"));
    await openNewWorkspaceSession(container);
    await act(async () => button("Start").click());
    await vi.waitFor(() => expect(container.textContent).toContain("Cannot switch"));
    drafts.saveSelection(null);
    await act(async () => button("Retry").click());
    await vi.waitFor(() =>
      expect(container.textContent).toContain("The open conversation has no saved selection"),
    );
    expect(container.querySelector("textarea")).toBeNull();
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("quit", null, [
        { cwd: selection.cwd, sessionFile: selection.sessionFile, count: 1 },
      ]),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    await act(async () => button("Retry").click());
    await vi.waitFor(() => expect(container.textContent).toContain("one.txt"));
  } finally {
    removeBridge();
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it.each([true, false])(
  "keeps the import command or newer composer text after picker cancellation (edited: %s)",
  async (edited) => {
    const selection = {
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      persistence: "persisted" as const,
      draft: "/import",
    };
    const session: NonNullable<ConversationState["session"]> = {
      sessionId: "one",
      cwd: selection.cwd,
      sessionFile: selection.sessionFile,
      status: "ready",
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    };
    vi.mocked(loadConversationSelection).mockResolvedValue(selection);
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    vi.mocked(chooseAttachments).mockResolvedValue([
      { path: "C:\\project\\one.txt", size: 10, sizeError: null },
    ]);
    let finishPicker!: (path: string | null) => void;
    vi.mocked(chooseSessionFile).mockReturnValue(
      new Promise((resolve) => (finishPicker = resolve)),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const drafts = await renderWithDraft(root, session, selection);
      await vi.waitFor(() => expect(container.textContent).toContain("Attach files"));
      const attach = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Attach files",
      );
      if (!attach) throw new Error("Missing attachment control");
      await act(async () => attach.click());
      const editor = container.querySelector("textarea");
      if (!editor) throw new Error("Missing draft");
      await act(async () =>
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      );
      if (edited) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
            editor,
            "newer text",
          );
          editor.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }
      const expected = edited ? "newer text" : selection.draft;
      expect(editor.value).toBe(expected);
      await act(async () => finishPicker(null));
      expect(editor.value).toBe(expected);
      expect(drafts.load(selection.sessionFile)?.draft).toBe(expected);
      expect(container.textContent).toContain("one.txt");
      expect(announceForeground).toHaveBeenCalledWith("Import canceled.");
      expect(container.textContent).not.toContain("Cannot send");
      expect(prepareConversationImport).not.toHaveBeenCalled();
      expect(openConversation).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.resetAllMocks();
    }
  },
);
it.each([
  { outcome: "success", edited: false },
  { outcome: "failure", edited: false },
  { outcome: "success", edited: true },
  { outcome: "failure", edited: true },
] as const)(
  "retains attachments after import $outcome with later edit: $edited",
  async ({ outcome, edited }) => {
    const selection = {
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      persistence: "persisted" as const,
      draft: "/import C:\\imports\\one.jsonl",
    };
    const target = {
      cwd: "C:\\project",
      sessionFile: "C:\\sessions\\one.jsonl",
      persistence: "persisted" as const,
      draft: "",
    };
    const session: NonNullable<ConversationState["session"]> = {
      sessionId: "one",
      cwd: selection.cwd,
      sessionFile: selection.sessionFile,
      status: "ready",
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    };
    vi.mocked(loadConversationSelection).mockResolvedValueOnce(selection).mockResolvedValue(target);
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    vi.mocked(chooseAttachments).mockResolvedValue([
      { path: "C:\\project\\one.txt", size: 10, sizeError: null },
    ]);
    vi.mocked(openConversation).mockResolvedValue({ sessionId: "two" });
    let finishImport!: () => void;
    if (edited)
      vi.mocked(prepareConversationImport).mockReturnValue(
        new Promise((resolve, reject) => {
          finishImport = () =>
            outcome === "success"
              ? resolve({ cwd: target.cwd, sessionFile: target.sessionFile })
              : reject(new Error("Invalid session file."));
        }),
      );
    else if (outcome === "success")
      vi.mocked(prepareConversationImport).mockResolvedValue({
        cwd: target.cwd,
        sessionFile: target.sessionFile,
      });
    else vi.mocked(prepareConversationImport).mockRejectedValue(new Error("Invalid session file."));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const drafts = await renderWithDraft(root, session, selection);
      await vi.waitFor(() => expect(container.textContent).toContain("Attach files"));
      const attach = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Attach files",
      );
      if (!attach) throw new Error("Missing attachment control");
      await act(async () => attach.click());
      const editor = container.querySelector("textarea");
      if (!editor) throw new Error("Missing draft");
      await act(async () =>
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      );
      const confirm = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === "Import session",
      );
      if (!confirm) throw new Error("Missing import confirmation");
      await act(async () => confirm.click());
      if (edited) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
            editor,
            "newer text",
          );
          editor.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(async () => finishImport());
        expect(editor.value).toBe("newer text");
        expect(container.textContent).toContain("one.txt");
        expect(openConversation).not.toHaveBeenCalled();
        expect(drafts.load(selection.sessionFile)?.draft).toBe("newer text");
        expect(container.textContent).toContain(
          outcome === "success" ? "The conversation or draft changed." : "Invalid session file.",
        );
        return;
      }
      expect(prepareConversationImport).toHaveBeenCalledWith("one", "C:\\imports\\one.jsonl");
      if (outcome === "success") {
        await vi.waitFor(() => expect(drafts.load(selection.sessionFile)?.draft).toBe(""));
        expect(openConversation).toHaveBeenCalledWith({
          cwd: target.cwd,
          sessionFile: target.sessionFile,
        });
        const reply = vi.fn().mockResolvedValue(undefined);
        const uninstall = installQuitDraftBridge(reply);
        try {
          await act(async () =>
            window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
          );
          await vi.waitFor(() =>
            expect(reply).toHaveBeenCalledWith("quit", null, [
              { cwd: selection.cwd, sessionFile: selection.sessionFile, count: 1 },
            ]),
          );
          await act(async () =>
            window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
          );
        } finally {
          uninstall();
        }
      } else {
        expect(editor.value).toBe(selection.draft);
        expect(drafts.load(selection.sessionFile)?.draft).toBe(selection.draft);
        expect(container.textContent).toContain("one.txt");
        expect(openConversation).not.toHaveBeenCalled();
        expect(container.textContent).toContain("Invalid session file.");
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.resetAllMocks();
    }
  },
);
it("keeps a rejected shell command and its attachments in the owning draft", async () => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted" as const,
    draft: "! echo hello",
  };
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\one.txt", size: 10, sizeError: null },
  ]);
  vi.mocked(sendConversation).mockRejectedValue(
    new HttpError("Shell commands cannot receive attachments.", 409, "prompt-rejected"),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderWithDraft(root, session, selection);
    await vi.waitFor(() => expect(container.textContent).toContain("Attach files"));
    const attach = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Attach files",
    );
    if (!attach) throw new Error("Missing attachment control");
    await act(async () => attach.click());
    await vi.waitFor(() => expect(container.textContent).toContain("one.txt"));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing draft");
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(container.textContent).toContain("Shell commands cannot receive attachments.");
    expect(container.textContent).not.toContain("Cannot send");
    expect(container.textContent).toContain("one.txt");
    expect(editor.value).toBe("! echo hello");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("keeps an export command and attachments when overwrite is canceled", async () => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted" as const,
    draft: "/export C:\\project\\history.html",
  };
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\one.txt", size: 10, sizeError: null },
  ]);
  vi.mocked(exportConversation).mockRejectedValue(
    new HttpError("File already exists.", 409, "export-exists"),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderWithDraft(root, session, selection);
    await vi.waitFor(() => expect(container.textContent).toContain("Attach files"));
    const attach = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Attach files",
    );
    if (!attach) throw new Error("Missing attachment control");
    await act(async () => attach.click());
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing draft");
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(document.body.textContent).toContain("Replace C:\\project\\history.html?");
    const cancel = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Cancel",
    );
    if (!cancel) throw new Error("Missing cancel button");
    await act(async () => cancel.click());
    expect(announceForeground).toHaveBeenCalledWith(
      "Export canceled; the existing file was not changed.",
    );
    expect(container.textContent).not.toContain("Cannot send");
    expect(container.textContent).toContain("one.txt");
    expect(editor.value).toBe(selection.draft);
    expect(exportConversation).toHaveBeenCalledTimes(1);
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it.each([
  { draft: "/export C:\\project\\history.html", path: "C:\\project\\history.html", format: "html" },
  { draft: "/export", path: "C:\\project\\history.jsonl", format: "jsonl" },
] as const)("exports from the composer and keeps attachments: $draft", async (example) => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted" as const,
    draft: example.draft,
  };
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\one.txt", size: 10, sizeError: null },
  ]);
  vi.mocked(chooseSessionFile).mockResolvedValue(example.path);
  vi.mocked(exportConversation).mockResolvedValue(example.path);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderWithDraft(root, session, selection);
    await vi.waitFor(() => expect(container.textContent).toContain("Attach files"));
    const attach = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Attach files",
    );
    if (!attach) throw new Error("Missing attachment control");
    await act(async () => attach.click());
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing draft");
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    if (example.draft === "/export") {
      const format = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === "Pi JSONL",
      );
      if (!format) throw new Error("Missing format control");
      await act(async () => format.click());
      expect(chooseSessionFile).toHaveBeenCalledWith("export-jsonl");
    }
    await vi.waitFor(() => expect(editor.value).toBe(""));
    expect(container.textContent).toContain("one.txt");
    expect(exportConversation).toHaveBeenCalledWith({
      sessionId: "one",
      path: example.path,
      format: example.format,
      overwrite: false,
    });
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
