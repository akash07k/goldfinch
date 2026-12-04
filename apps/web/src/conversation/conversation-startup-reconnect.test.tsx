// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
  sendConversation,
} from "./conversation";
import { ConversationView } from "./conversation-view";
import { setRemoteController, setRemoteMode } from "../platform/http";

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("restarts an unfinished initial restore with the replacement controller", async () => {
  const old = {
    cwd: "C:\\old",
    sessionFile: "C:\\old.jsonl",
    persistence: "persisted" as const,
    draft: "old",
  };
  const fresh = { ...old, cwd: "C:\\fresh", sessionFile: "C:\\fresh.jsonl" };
  let release!: (value: typeof old) => void;
  vi.mocked(loadConversationSelection)
    .mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    .mockResolvedValue(fresh);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "fresh" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    setRemoteMode(true);
    setRemoteController("first");
    await act(async () => root.render(<ConversationView session={null} connected />));
    setRemoteController(undefined);
    await act(async () => root.render(<ConversationView session={null} connected={false} />));
    setRemoteController("second");
    await act(async () => root.render(<ConversationView session={null} connected />));
    await vi.waitFor(() =>
      expect(openConversation).toHaveBeenCalledWith({
        cwd: fresh.cwd,
        sessionFile: fresh.sessionFile,
      }),
    );
    await act(async () => release(old));
    expect(openConversation).not.toHaveBeenCalledWith({
      cwd: old.cwd,
      sessionFile: old.sessionFile,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.resetAllMocks();
  }
});

it("waits for the first remote controller before restoring", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    setRemoteMode(true);
    await act(async () => root.render(<ConversationView session={null} connected={false} />));
    expect(loadConversationSelection).not.toHaveBeenCalled();
    setRemoteController("first");
    await act(async () => root.render(<ConversationView session={null} connected />));
    await vi.waitFor(() => expect(loadConversationSelection).toHaveBeenCalledOnce());
    expect(container.textContent).toContain("New session");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.resetAllMocks();
  }
});

it("keeps an unsaved editor mounted if reconnect changes the session identity", async () => {
  const unsent = {
    cwd: "C:\\project",
    sessionFile: "C:\\unsent.jsonl",
    persistence: "unpersisted" as const,
    draft: "saved text",
  };
  const reopened = { ...unsent, sessionFile: "C:\\new.jsonl", persistence: "uncertain" as const };
  const session = {
    sessionId: "unsent",
    sessionFile: unsent.sessionFile,
    cwd: unsent.cwd,
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(unsent);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [unsent]);
  try {
    setRemoteMode(true);
    setRemoteController("first");
    await act(async () => root.render(<ConversationView session={session} connected />));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing editor");
    setRemoteController(undefined);
    await act(async () => root.render(<ConversationView session={session} connected={false} />));
    const failingStorage = vi.spyOn(root.storage, "setItem").mockImplementation(() => {
      throw new Error("Storage full");
    });

    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Textarea value setter not found");
    await act(async () => {
      descriptor.set?.call(editor, "unsaved text");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(loadConversationSelection)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(reopened);
    vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "new" });
    setRemoteController("second");
    await act(async () => root.render(<ConversationView session={session} connected />));
    await vi.waitFor(() => expect(container.textContent).toContain("Storage full"));
    expect(container.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("unsaved text");
    expect(root.store.load(unsent.sessionFile)?.draft).toBe("saved text");
    expect(root.store.load(reopened.sessionFile)).toBeNull();
    failingStorage.mockRestore();
    const retryStorage = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry local draft storage",
    );
    if (!retryStorage) throw new Error("Missing local draft retry");
    await act(async () => retryStorage.click());
    vi.mocked(loadConversationSelection).mockResolvedValue(reopened);
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry",
    );
    if (!retry) throw new Error("Missing conversation retry");
    await act(async () => retry.click());
    await vi.waitFor(() =>
      expect(root.store.load(reopened.sessionFile)?.draft).toBe("unsaved text"),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.restoreAllMocks();
    vi.resetAllMocks();
  }
});

it.each(["accepted", "uncertain"] as const)(
  "requires review of an in-flight %s send before copying a replaced draft",
  async (outcome) => {
    const unsent = {
      cwd: "C:\\project",
      sessionFile: "C:\\unsent.jsonl",
      persistence: "unpersisted" as const,
      draft: "pending text",
    };
    const reopened = { ...unsent, sessionFile: "C:\\new.jsonl", persistence: "uncertain" as const };
    const session = {
      sessionId: "unsent",
      sessionFile: unsent.sessionFile,
      cwd: unsent.cwd,
      status: "ready" as const,
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    };
    vi.mocked(loadConversationSelection).mockResolvedValueOnce(unsent);
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    let finish!: () => void;
    vi.mocked(sendConversation).mockReturnValueOnce(
      new Promise<void>((resolve, reject) => {
        finish = () => (outcome === "accepted" ? resolve() : reject(new Error("Connection lost")));
      }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container, [unsent]);
    try {
      setRemoteMode(true);
      setRemoteController("first");
      await act(async () => root.render(<ConversationView session={session} connected />));
      const editor = container.querySelector("textarea");
      if (!editor) throw new Error("Missing editor");
      await act(async () =>
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      );
      setRemoteController(undefined);
      await act(async () => root.render(<ConversationView session={session} connected={false} />));
      vi.mocked(loadConversationSelection)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(reopened);
      vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "new" });
      setRemoteController("second");
      await act(async () => root.render(<ConversationView session={session} connected />));
      await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
      expect(root.store.load(reopened.sessionFile)).toBeNull();
      await act(async () => finish());
      await vi.waitFor(() => expect(container.textContent).toContain("needs review"));
      expect(root.store.load(unsent.sessionFile)?.draft).toBe("pending text");
      expect(root.store.load(reopened.sessionFile)).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      setRemoteMode(false);
      vi.restoreAllMocks();
      vi.resetAllMocks();
    }
  },
);

it("does not reopen an unsent session while its hidden draft has a failed save", async () => {
  const saved = {
    cwd: "C:\\project",
    sessionFile: "C:\\saved.jsonl",
    persistence: "persisted" as const,
    draft: "saved draft",
  };
  const unsent = {
    ...saved,
    sessionFile: "C:\\unsent.jsonl",
    persistence: "unpersisted" as const,
    draft: "remembered draft",
  };
  const reopened = { ...unsent, sessionFile: "C:\\fresh.jsonl", persistence: "uncertain" as const };
  const session = (sessionFile: string, sessionId: string) => ({
    sessionId,
    sessionFile,
    cwd: saved.cwd,
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  });
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadConversationSelection).mockResolvedValue(saved);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [saved, unsent, reopened]);
  try {
    await act(async () =>
      root.render(<ConversationView session={session(saved.sessionFile, "saved")} connected />),
    );
    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Open unsent draft"),
    );
    if (!button) throw new Error("Missing unsent draft control");
    vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "unsent" });
    vi.mocked(loadConversationSelection).mockResolvedValueOnce(unsent);
    await act(async () => button.click());
    await act(async () =>
      root.render(<ConversationView session={session(unsent.sessionFile, "unsent")} connected />),
    );
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing unsent editor");
    let finishSend!: () => void;
    vi.mocked(sendConversation).mockReturnValueOnce(
      new Promise<void>((resolve) => (finishSend = resolve)),
    );
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "saved" });
    vi.mocked(loadConversationSelection).mockResolvedValueOnce(saved);
    const create = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "New session",
    );
    if (!create) throw new Error("Missing session control");
    await act(async () => create.click());
    const start = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Start",
    );
    if (!start) throw new Error("Missing session start control");
    await act(async () => start.click());
    await act(async () =>
      root.render(<ConversationView session={session(saved.sessionFile, "saved")} connected />),
    );
    vi.spyOn(root.storage, "setItem").mockImplementation(() => {
      throw new Error("Disk unavailable");
    });
    await act(async () => finishSend());
    const reopen = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Open unsent draft"),
    );
    if (!reopen) throw new Error("Missing unsent draft control");
    vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "fresh" });
    vi.mocked(loadConversationSelection).mockResolvedValueOnce(reopened);
    await act(async () => reopen.click());
    await vi.waitFor(() => expect(container.textContent).toContain("Disk unavailable"));
    expect(openConversation).toHaveBeenCalledTimes(2);
    expect(root.store.load(unsent.sessionFile)?.draft).toBe(unsent.draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  }
});
