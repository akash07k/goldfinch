// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState, InputRequest } from "contracts";
import { loadConversationSelection, loadSessionVisits, openConversation } from "./conversation";
import { ConversationView } from "./conversation-view";

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  respondToInput: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({
  chooseWorkingDirectory: vi.fn(),
  chooseAttachments: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps focus in a foreground trust request when session switching finishes", async () => {
  const first = {
    cwd: "C:\\first",
    sessionFile: "C:\\sessions\\first.jsonl",
    persistence: "persisted" as const,
    draft: "",
  };
  const next = { ...first, cwd: "C:\\next", sessionFile: "C:\\sessions\\next.jsonl" };
  const initial: NonNullable<ConversationState["session"]> = {
    sessionId: "first",
    cwd: first.cwd,
    sessionFile: first.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const trust: InputRequest = {
    id: "trust",
    sessionId: "next",
    method: "project-trust",
    title: "Trust this project?",
  };
  const pending = { ...initial, sessionId: "next", cwd: next.cwd, inputs: [trust] };
  let finish!: (value: { sessionId: string }) => void;
  vi.mocked(loadConversationSelection).mockResolvedValue(first);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockReturnValue(new Promise((resolve) => (finish = resolve)));

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (session: NonNullable<ConversationState["session"]>) =>
    root.render(<ConversationView session={session} connected />);
  try {
    await act(async () => render(initial));
    await vi.waitFor(() => expect(container.querySelector("textarea")).not.toBeNull());
    const newSession = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "New workspace session",
    );
    if (!newSession) throw new Error("Missing New session button");
    await act(async () => newSession.click());
    const start = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Start",
    );
    if (!start) throw new Error("Missing Start button");
    await act(async () => start.click());
    await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
    await act(async () => render(pending));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    await vi.waitFor(() => expect(dialog?.contains(document.activeElement)).toBe(true));
    vi.mocked(loadConversationSelection).mockResolvedValue(next);
    await act(async () => finish({ sessionId: "next" }));
    expect(dialog?.contains(document.activeElement)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
