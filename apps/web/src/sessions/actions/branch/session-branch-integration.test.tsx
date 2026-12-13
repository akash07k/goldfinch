// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../../../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { ConversationView } from "../../../conversation/conversation-view";
import { toastForeground } from "../../../feedback/foreground-toast";
import {
  createSessionBranch,
  loadConversationSelection,
  loadSessionHistory,
  loadSessionVisits,
  openConversation,
  releaseClearedSession,
  sendConversation,
} from "../../../conversation/conversation";

vi.mock("../../../conversation/conversation", () => ({
  createSessionBranch: vi.fn(),
  loadConversationSelection: vi.fn(),
  loadSessionHistory: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  releaseClearedSession: vi.fn(),
  sendConversation: vi.fn(),
}));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("consumes a named /clear and flushes its source draft", async () => {
  const name = "My new conversation";
  const source = {
    cwd: "C:\\project",
    sessionFile: "C:\\source.jsonl",
    persistence: "persisted" as const,
    draft: "",
  };
  const destination = {
    cwd: source.cwd,
    sessionFile: "C:\\destination.jsonl",
    persistence: "unpersisted" as const,
    draft: "",
  };
  const session = {
    sessionId: "source",
    cwd: source.cwd,
    sessionFile: source.sessionFile,
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(source);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(releaseClearedSession).mockResolvedValue({ status: "released" });
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    sessionFile: destination.sessionFile,
    cwd: destination.cwd,
  });

  vi.mocked(openConversation).mockImplementation(async () => {
    vi.mocked(loadConversationSelection).mockResolvedValue(destination);
    return { sessionId: "destination" };
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [source, destination]);
  try {
    await act(async () => root.render(<ConversationView session={session} connected />));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing composer");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    await act(async () => {
      descriptor?.set?.call(editor, name ? `/clear ${name}` : "/clear");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Send",
    );
    if (!send) throw new Error("Missing send button");
    await act(async () => {
      send.click();
      await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(openConversation).toHaveBeenCalledWith({
        cwd: destination.cwd,
        sessionFile: destination.sessionFile,
      }),
    );
    expect(createSessionBranch).toHaveBeenCalledWith({
      sessionId: "source",
      kind: "clear",
      ...(name ? { name } : {}),
    });
    expect(releaseClearedSession).toHaveBeenCalledWith("source", "destination");
    expect(root.store.load(source.sessionFile)?.draft).toBe("");
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it.each([false, true])(
  "reports a refused /clear without opening another session (active: %s)",
  async (active) => {
    const source = {
      cwd: "C:\\project",
      sessionFile: "C:\\source.jsonl",
      persistence: "persisted" as const,
      draft: "",
    };
    const session = {
      sessionId: "source",
      cwd: source.cwd,
      sessionFile: source.sessionFile,
      status: "ready" as const,
      idle: !active,
      canSend: true,
      inputs: [],
      diagnostics: [],
      entries: [],
      queues: { steering: [], followUp: ["Queued"] },
    };
    vi.mocked(loadConversationSelection).mockResolvedValue(source);
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    vi.mocked(createSessionBranch).mockRejectedValue(
      new Error("Resolve queued or recalled messages before clearing the session."),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container, [source]);
    try {
      await act(async () => root.render(<ConversationView session={session} connected />));
      const editor = container.querySelector("textarea");
      if (!editor) throw new Error("Missing composer");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          editor,
          "/clear",
        );
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await Promise.resolve();
      });
      await vi.waitFor(() =>
        expect(toastForeground).toHaveBeenCalledWith(
          expect.stringContaining("Resolve queued or recalled messages before clearing"),
          "error",
        ),
      );
      expect(openConversation).not.toHaveBeenCalled();
      expect(sendConversation).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.resetAllMocks();
    }
  },
);

it("opens a fork with the locally restored message in its composer", async () => {
  const source = {
    cwd: "C:\\project",
    sessionFile: "C:\\source.jsonl",
    persistence: "persisted" as const,
    draft: "",
  };
  const destination = {
    cwd: source.cwd,
    sessionFile: "C:\\destination.jsonl",
    persistence: "uncertain" as const,
    draft: "",
  };
  const session = {
    sessionId: "source",
    cwd: source.cwd,
    sessionFile: source.sessionFile,
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(source);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadSessionHistory).mockResolvedValue({
    sessionId: "source",
    leafId: "text",
    latestUserMessageId: "text",
    entries: [
      {
        id: "text",
        parentId: null,
        label: "user: Text",
        restoresText: true,
        forkable: true,
        searchText: "Text",
        filters: ["all"],
      },
    ],
  });
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    cwd: destination.cwd,
    sessionFile: destination.sessionFile,
    selectedText: "Restored fork text",
  });
  vi.mocked(openConversation).mockImplementation(async () => {
    vi.mocked(loadConversationSelection).mockResolvedValue(destination);
    return { sessionId: "destination" };
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [source]);
  try {
    await act(async () => root.render(<ConversationView session={session} connected />));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing composer");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "/fork",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Send",
    );
    if (!send) throw new Error("Missing send button");
    await act(async () => {
      send.click();
      await Promise.resolve();
    });
    const item = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "user: Text",
    );
    if (!item) throw new Error("Missing fork target");
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
    await vi.waitFor(() =>
      expect(openConversation).toHaveBeenCalledWith({
        cwd: destination.cwd,
        sessionFile: destination.sessionFile,
      }),
    );
    await act(async () =>
      root.render(
        <ConversationView
          session={{ ...session, sessionId: "destination", sessionFile: destination.sessionFile }}
          connected
        />,
      ),
    );
    expect(container.querySelector<HTMLTextAreaElement>("#conversation-draft")?.value).toBe(
      "Restored fork text",
    );
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
