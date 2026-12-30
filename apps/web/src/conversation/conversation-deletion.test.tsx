// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import type { ConversationState, SessionDiscovery } from "contracts";
import { loadConversationSelection, loadSessionVisits, openConversation } from "./conversation";
import { ConversationView } from "./conversation-view";
import { installQuitDraftBridge } from "../platform/quit-draft";

vi.mock("./conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn().mockResolvedValue([]),
  loadConversationSelection: vi.fn(),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "one", commands: [] }),
  loadSessionPaths: vi.fn().mockResolvedValue({ items: [], warnings: [] }),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function mockDeletionRequests() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request body");
      const request = JSON.parse(options.body) as { action: string };
      return new Response(
        JSON.stringify(
          request.action === "prepare"
            ? { token: "prepared", unsaved: false }
            : request.action === "status"
              ? { status: "ready" }
              : { ok: true },
        ),
      );
    }),
  );
}

it.each(["recycled", "canceled-or-aborted"] as const)(
  "handles current draft and attachment after Windows reports %s",
  async (outcome) => {
    const selection = {
      cwd: "C:\\project",
      sessionFile: "C:\\sessions\\one.jsonl",
      persistence: "persisted" as const,
      draft: "unsent text",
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
              firstMessage: "hello",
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
    };
    vi.mocked(loadConversationSelection).mockResolvedValue(selection);
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    const invoke = vi.fn().mockImplementation((command: string) => {
      if (command.endsWith("choose_attachments"))
        return Promise.resolve([{ path: "C:\\project\\one.txt", size: 10, sizeError: null }]);
      return Promise.resolve(command.endsWith("recycle_session") ? { outcome } : undefined);
    });

    window.__TAURI__ = { core: { invoke } };
    mockDeletionRequests();
    const reply = vi.fn().mockResolvedValue(undefined);
    const removeBridge = installQuitDraftBridge(reply);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container, [selection]);
    try {
      await act(async () =>
        root.render(<ConversationView session={session} connected discovery={discovery} />),
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>("#sessions-disclosure")?.click(),
      );
      const attach = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Attach files",
      );
      if (!attach) throw new Error("Missing attachment picker");
      await act(async () => attach.click());
      expect(container.textContent).toContain("one.txt");
      const item = document.getElementById(`session-${encodeURIComponent(selection.sessionFile)}`);
      if (!item) throw new Error("Missing session item");
      await act(async () => {
        item.focus();
        item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      });
      const form = document.querySelector("[role=dialog] form");
      if (!form) throw new Error("Missing deletion form");
      await act(async () =>
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      if (outcome === "recycled") {
        expect(container.querySelector("textarea")).toBeNull();
        const create = container.querySelector<HTMLButtonElement>("#new-session");
        expect(unavailable(create)).toBe(false);
        expect(document.activeElement).toBe(create);
      } else {
        expect(container.querySelector("textarea")?.value).toBe("unsent text");
        expect(container.textContent).toContain("one.txt");
      }
      expect(root.store.load(selection.sessionFile)?.draft).toBe("unsent text");
      expect(root.store.loadSelection()?.sessionFile ?? null).toBe(
        outcome === "recycled" ? null : selection.sessionFile,
      );
      await act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
      );
      await vi.waitFor(() =>
        expect(reply).toHaveBeenCalledWith(
          "quit",
          null,
          outcome === "recycled"
            ? []
            : [{ cwd: selection.cwd, sessionFile: selection.sessionFile, count: 1 }],
        ),
      );
    } finally {
      removeBridge();
      await act(async () => root.unmount());
      container.remove();
      delete window.__TAURI__;
      vi.unstubAllGlobals();
      vi.resetAllMocks();
    }
  },
);

it("preserves the current draft and attachment when deleting a background session", async () => {
  const first = {
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\one.jsonl",
    persistence: "persisted" as const,
    draft: "first draft",
  };
  const second = { ...first, sessionFile: "C:\\sessions\\two.jsonl", draft: "second draft" };
  const makeSession = (
    id: string,
    selection: typeof first,
  ): NonNullable<ConversationState["session"]> => ({
    sessionId: id,
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  });
  const firstSession = makeSession("one", first);
  const secondSession = makeSession("two", second);
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd: first.cwd,
        sessions: [first, second].map((selection, index) => ({
          id: index ? "two" : "one",
          path: selection.sessionFile,
          cwd: selection.cwd,
          firstMessage: index ? "Second" : "First",
          modified: "2026-01-01T00:00:00.000Z",
          messageCount: 1,
        })),
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "two" });
  let pickerCount = 0;
  const invoke = vi.fn().mockImplementation((command: string) => {
    if (command.endsWith("choose_attachments")) {
      pickerCount++;
      return Promise.resolve([
        { path: `C:\\project\\${pickerCount}.txt`, size: 10, sizeError: null },
      ]);
    }
    return Promise.resolve(
      command.endsWith("recycle_session") ? { outcome: "recycled" } : undefined,
    );
  });
  window.__TAURI__ = { core: { invoke } };
  mockDeletionRequests();
  const reply = vi.fn().mockResolvedValue(undefined);
  const removeBridge = installQuitDraftBridge(reply);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [first, second]);
  const render = (current: NonNullable<ConversationState["session"]>) => (
    <ConversationView session={current} connected discovery={discovery} />
  );
  const button = (label: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!found) throw new Error(`Missing ${label}`);
    return found;
  };
  try {
    await act(async () => root.render(render(firstSession)));
    await act(async () => button("Attach files").click());
    const other = document.getElementById(`session-${encodeURIComponent(second.sessionFile)}`);
    if (!other) throw new Error("Missing other session");
    await act(async () =>
      other.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () => root.render(render(secondSession)));
    await vi.waitFor(() => expect(container.querySelector("textarea")?.value).toBe("second draft"));
    await act(async () => button("Attach files").click());
    expect(container.textContent).toContain("2.txt");
    const target = document.getElementById(`session-${encodeURIComponent(first.sessionFile)}`);
    if (!target) throw new Error("Missing background session");
    await act(async () => {
      target.focus();
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    const form = document.querySelector("[role=dialog] form");
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(container.querySelector("textarea")?.value).toBe("second draft");
    expect(container.textContent).toContain("2.txt");
    expect(root.store.load(first.sessionFile)?.draft).toBe("first draft");
    await act(async () =>
      window.dispatchEvent(
        new CustomEvent("goldfinch:prepare-quit", { detail: "quit-background" }),
      ),
    );
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("quit-background", null, [
        { cwd: second.cwd, sessionFile: second.sessionFile, count: 1 },
      ]),
    );
  } finally {
    removeBridge();
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});
