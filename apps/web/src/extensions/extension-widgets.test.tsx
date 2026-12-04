// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { loadConversationSelection, openConversation } from "../conversation/conversation";
import { ConversationView } from "../conversation/conversation-view";

vi.mock("../conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn().mockResolvedValue([]),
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

it("places the selected session's extension widgets around its composer and removes cleared widgets", async () => {
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted" as const,
    draft: "",
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "session" });
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "session",
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
    extensionUI: {
      statuses: [],
      widgets: [
        { key: "a", lines: ["Above", "second line"], placement: "aboveEditor" },
        { key: "b", lines: ["Below"], placement: "belowEditor" },
      ],
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ConversationView session={session} connected />));
    await vi.waitFor(() => expect(container.querySelector("#conversation-draft")).not.toBeNull());
    const editor = container.querySelector("#conversation-draft")!;
    const above = container.querySelector('[aria-label="Extension widgets above composer"]')!;
    const below = container.querySelector('[aria-label="Extension widgets below composer"]')!;
    expect(above.textContent).toBe("Above\nsecond line");
    expect(below.textContent).toBe("Below");
    expect(above.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(editor.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(above.querySelector("[aria-live]")).toBeNull();
    await act(async () =>
      root.render(
        <ConversationView
          session={{
            ...session,
            extensionUI: {
              statuses: [],
              widgets: [{ key: "a", lines: ["Moved"], placement: "belowEditor" }],
            },
          }}
          connected
        />,
      ),
    );
    expect(container.querySelector('[aria-label="Extension widgets above composer"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Extension widgets below composer"]')?.textContent,
    ).toBe("Moved");
    await act(async () =>
      root.render(<ConversationView session={{ ...session, extensionUI: undefined }} connected />),
    );
    expect(container.querySelector('[aria-label^="Extension widgets"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
