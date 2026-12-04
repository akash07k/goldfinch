// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
} from "../conversation/conversation";
import { ConversationView } from "../conversation/conversation-view";
import { announceForeground } from "../feedback/foreground-announcement";

vi.mock("../conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("treats equivalent session paths as the current session throughout navigation", async () => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\one.jsonl",
    persistence: "persisted" as const,
    draft: "Keep my draft",
  };
  const session = {
    sessionId: "one",
    cwd: selection.cwd,
    sessionFile: "c:/SESSIONS/ONE.jsonl",
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd: selection.cwd,
        sessions: [
          {
            id: "one",
            path: selection.sessionFile,
            cwd: selection.cwd,
            firstMessage: "First",
            modified: "2026-01-01T00:00:00.000Z",
            messageCount: 1,
          },
        ],
        today: ["c:/SESSIONS/ONE.jsonl"],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "one" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [selection]);
  root.store.save({
    ...selection,
    sessionFile: "c:/SESSIONS/ONE.jsonl",
    persistence: "unpersisted",
  });
  try {
    await act(async () => root.render(<ConversationView session={null} connected />));
    await vi.waitFor(() => expect(openConversation).toHaveBeenCalled());
    await act(async () =>
      root.render(<ConversationView session={session} discovery={discovery} connected />),
    );
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft")!;
    expect(editor.value).toBe("Keep my draft");
    expect(editor.readOnly).toBe(false);
    expect(container.textContent).not.toContain("Open unsent draft");
    const item = document.getElementById(`session-${encodeURIComponent(selection.sessionFile)}`)!;
    expect(item.getAttribute("aria-current")).toBe("true");
    expect(
      document.getElementById(`today-session-${encodeURIComponent(selection.sessionFile)}`),
    ).not.toBeNull();
    vi.mocked(openConversation).mockClear();
    await act(async () =>
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(openConversation).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenCalledWith("This session is already open.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
