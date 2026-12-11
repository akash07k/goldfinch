// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadConversationSelection, loadSessionVisits, openConversation } from "./conversation";
import { ConversationView } from "./conversation-view";

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  delete window.__TAURI__;
  vi.resetAllMocks();
});

it("reopens the remembered session and its frontend-owned draft", async () => {
  window.__TAURI__ = { core: { invoke: vi.fn() } };
  const saved = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\one.jsonl",
    persistence: "persisted" as const,
    draft: "unsent draft",
  };
  const opened = { ...saved, persistence: "uncertain" as const, draft: "" };
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValue(opened);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "one" });
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createDraftRoot(container, [saved]);
  root.store.saveSelection(saved);
  try {
    await act(async () => root.render(<ConversationView session={null} connected />));
    await vi.waitFor(() =>
      expect(openConversation).toHaveBeenCalledWith({
        cwd: saved.cwd,
        sessionFile: saved.sessionFile,
      }),
    );
    const session = {
      sessionId: "one",
      cwd: saved.cwd,
      sessionFile: saved.sessionFile,
      status: "ready" as const,
      idle: true,
      entries: [],
      inputs: [],
      diagnostics: [],
    };
    await act(async () => root.render(<ConversationView session={session} connected />));
    await vi.waitFor(() => expect(container.querySelector("textarea")?.value).toBe(saved.draft));
    expect(root.store.load(saved.sessionFile)?.draft).toBe(saved.draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reopens the latest visit on a fresh desktop without an owned selection", async () => {
  window.__TAURI__ = { core: { invoke: vi.fn() } };
  const visit = { cwd: "C:\\project", sessionFile: "C:\\project\\last.jsonl" };
  const opened = { ...visit, persistence: "uncertain" as const, draft: "" };
  vi.mocked(loadConversationSelection)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValue(opened);
  vi.mocked(loadSessionVisits).mockResolvedValue([visit]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "last" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createDraftRoot(container);
  try {
    await act(async () => root.render(<ConversationView session={null} connected />));
    await vi.waitFor(() => expect(openConversation).toHaveBeenCalledWith(visit));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
