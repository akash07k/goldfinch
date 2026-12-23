// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../../../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import {
  createHandoffDestination,
  generateHandoff,
  loadConversationSelection,
  loadModels,
  loadSessionVisits,
  openConversation,
  sendConversation,
} from "../../../conversation/conversation";
import { ConversationView } from "../../../conversation/conversation-view";
import { toastForeground } from "../../../feedback/foreground-toast";

vi.mock("../../../conversation/conversation", () => ({
  createHandoffDestination: vi.fn(),
  generateHandoff: vi.fn(),
  loadModels: vi.fn(),
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
}));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("routes /hand-off through the reviewable workflow without sending the command or prompt", async () => {
  const source = {
    cwd: "C:\\project",
    sessionFile: "C:\\source.jsonl",
    persistence: "persisted" as const,
    draft: "",
  };
  const target = {
    ...source,
    sessionFile: "C:\\next.jsonl",
    persistence: "unpersisted" as const,
    draft: "Generated",
  };
  const model = { provider: "p", id: "m", name: "Model" };
  const session = {
    sessionId: "source",
    cwd: source.cwd,
    sessionFile: source.sessionFile,
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
    model,
    thinkingLevel: "high",
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(source);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadModels).mockResolvedValue({ all: [model], scoped: [] });
  vi.mocked(generateHandoff).mockResolvedValue({
    sessionId: "source",
    prompt: "Generated",
    truncated: false,
    sourceSelection: { provider: "p", id: "m", thinkingLevel: "high" },
  });
  vi.mocked(createHandoffDestination).mockResolvedValue({
    status: "created",
    sessionId: "next",
    cwd: target.cwd,
    sessionFile: target.sessionFile,
  });
  vi.mocked(openConversation).mockImplementation(async () => {
    vi.mocked(loadConversationSelection).mockResolvedValue(target);
    return { sessionId: "next" };
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ConversationView session={session} connected />));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing composer");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "/hand-off --live --same Continue",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Send",
    );
    if (!send) throw new Error("Missing send button");
    await act(async () => send.click());
    const generate = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Generate handoff",
    );
    if (!generate) throw new Error("Missing generate button");
    expect(unavailable(generate)).toBe(false);
    await act(async () => generate.click());
    expect(generateHandoff).toHaveBeenCalledWith({
      sessionId: "source",
      writer: { kind: "live" },
      instructions: "Continue",
    });

    expect(createHandoffDestination).toHaveBeenCalledWith({
      sessionId: "source",
      continuation: { provider: "p", id: "m", thinkingLevel: "high" },
    });
    expect(root.store.load(target.sessionFile)?.draft).toBe("Generated");
    expect(sendConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("preserves a changed composer draft when a pending handoff setup becomes stale", async () => {
  const session = {
    sessionId: "source",
    cwd: "C:\\project",
    sessionFile: "C:\\source.jsonl",
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
    model: { provider: "p", id: "m", name: "Model" },
  };
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: session.cwd,
    sessionFile: session.sessionFile,
    persistence: "persisted",
    draft: "",
  });
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadModels).mockResolvedValue({ all: [session.model], scoped: [] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const setDraft = (editor: HTMLTextAreaElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      value,
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    await act(async () => root.render(<ConversationView session={session} connected />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft")!;
    await act(async () => {
      setDraft(editor, "/hand-off --live --same");
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const generate = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Generate handoff",
    )!;
    await act(async () => setDraft(editor, "New draft"));
    await act(async () => generate.click());
    expect(editor.value).toBe("New draft");
    expect(generateHandoff).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith(
      "Handoff setup closed because the conversation or draft changed.",
      "info",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
