// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { openNewWorkspaceSession } from "../test-support/new-session";
import { expect, it, vi } from "vite-plus/test";
import { loadConversationSelection, loadSessionVisits, openConversation } from "./conversation";
import { ConversationView } from "./conversation-view";
import { toastForeground } from "../feedback/foreground-toast";

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../extensions/extension-editor-api", () => ({
  claimEditorAction: vi.fn(),
  acknowledgeEditorAction: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(text: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent === text,
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

it("reports an unsent-draft lookup failure and allows retry", async () => {
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  vi.spyOn(root.store, "listOwn").mockImplementationOnce(() => {
    throw new Error("Cannot read drafts");
  });
  try {
    await act(async () => root.render(<ConversationView session={null} connected />));
    expect(container.textContent).toContain("Cannot check unsent drafts: Cannot read drafts");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot check unsent drafts: Cannot read drafts",
      "error",
    );
    const retry = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Retry checking drafts"),
    );
    if (!retry) throw new Error("Missing draft retry");
    retry.focus();
    await act(async () => retry.click());
    expect(container.textContent).not.toContain("Cannot check unsent drafts");
    expect(document.activeElement).toBe(
      container.querySelector('section[aria-labelledby="conversation-title"]'),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it.each(["persisted", "unpersisted"] as const)(
  "lets the frontend start another conversation without discarding a missing %s session draft",
  async (persistence) => {
    const saved = {
      cwd: "C:\\project",
      sessionFile: "C:\\missing.jsonl",
      persistence,
      draft: "Keep this draft",
    };
    vi.mocked(loadConversationSelection).mockResolvedValue(null);
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    vi.mocked(openConversation).mockRejectedValue(new Error("Session history is missing"));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.store.save(saved);
    root.store.saveSelection(saved);
    try {
      await act(async () => root.render(<ConversationView session={null} connected />));
      expect(container.textContent).toContain("Session history is missing");
      expect(container.textContent).toContain("Review saved local drafts");
      await act(async () => button("Start a different conversation").click());
      expect(root.store.load(saved.sessionFile)?.draft).toBe(saved.draft);
      expect(root.store.loadSelection()).toBeNull();
      expect(openConversation).toHaveBeenCalledTimes(1);
      expect(container.textContent).not.toContain("Session history is missing");
      await openNewWorkspaceSession(container);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        "New workspace session",
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.resetAllMocks();
    }
  },
);
