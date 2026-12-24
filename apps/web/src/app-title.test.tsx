// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationEvent, SessionDiscovery } from "contracts";
import App from "./App";
import { subscribeFoundation } from "./platform/foundation";
import { toastForeground } from "./feedback/foreground-toast";
import { desktopAction } from "./platform/platform";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
}));
vi.mock("./platform/platform", () => ({
  desktopAction: vi.fn().mockRejectedValue(new Error("unavailable")),
  desktopStatus: vi.fn(),
  hasDesktop: () => false,
}));
vi.mock("./conversation/conversation-view", () => ({ ConversationView: () => null }));
vi.mock("./feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps the document title aligned with the selected session", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/pending")) return Response.json([]);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 0 });
      return Response.json({
        entries: [
          {
            id: "notice",
            source: "backend",
            kind: "error",
            message: "Session one: Tool read failed.",
            sessionId: "one",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
    }),
  );
  let conversation!: (event: ConversationEvent) => void;
  let discovery!: (event: SessionDiscovery) => void;
  vi.mocked(subscribeFoundation).mockImplementation(
    (_state, connection, _error, onConversation, _invalid, onDiscovery) => {
      if (!onConversation || !onDiscovery) throw new Error("Missing subscribers");
      conversation = onConversation;
      discovery = onDiscovery;
      connection("connected");
      return () => {};
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session = (id: string, text?: string, title?: string): ConversationEvent => ({
    type: "conversation-state",
    session: {
      sessionId: id,
      sessionFile: `C:\\sessions\\${id}.jsonl`,
      cwd: "C:\\project",
      status: "ready",
      idle: true,
      inputs: [],
      diagnostics: [],
      ...(title ? { extensionUI: { title, statuses: [], widgets: [] } } : {}),
      entries: text
        ? [{ id: "first", entry: { type: "message", message: { role: "user", content: text } } }]
        : [],
    },
  });

  const discovered = (name?: string): SessionDiscovery => ({
    type: "session-discovery",
    errors: [],
    directories: [
      {
        cwd: "C:\\project",
        sessions: [
          {
            id: "one",
            path: "C:\\sessions\\one.jsonl",
            cwd: "C:\\project",
            name,
            firstMessage: "First message",
            messageCount: 1,
            modified: "2026-01-01T00:00:00.000Z",
          },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
  });
  try {
    document.title = "Goldfinch";
    await act(async () => root.render(<App />));
    expect(document.title).toBe("Goldfinch");
    expect(container.querySelector("h1")?.textContent).toBe("Goldfinch");
    await act(async () => conversation(session("one")));
    expect(document.title).toBe("New session — Goldfinch");
    expect(container.querySelector("h1")?.textContent).toBe("New session");
    await act(async () => conversation(session("one", "First message")));
    expect(document.title).toBe("First message — Goldfinch");
    await act(async () => discovery(discovered()));
    expect(document.title).toBe("First message — Goldfinch");
    await act(async () => discovery(discovered("Test")));
    expect(document.title).toBe("Test — Goldfinch");
    const notifications = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.startsWith("Notifications"),
    );
    if (!notifications) throw new Error("Missing notifications button");
    await act(async () => notifications.click());
    expect(container.textContent).toContain("Session Test: Tool read failed.");
    await act(async () => discovery(discovered("Renamed")));
    expect(document.title).toBe("Renamed — Goldfinch");
    expect(container.textContent).toContain("Session Renamed: Tool read failed.");
    expect(container.querySelector("h1")?.textContent).toBe("Renamed");
    await act(async () =>
      discovery({ type: "session-discovery-error", message: "Cannot refresh sessions." }),
    );
    expect(document.title).toBe("Renamed — Goldfinch");
    expect(container.textContent).toContain("Session Renamed: Tool read failed.");
    const retained = session("one", "First message");
    if (retained.type !== "conversation-state" || !retained.session)
      throw new Error("Missing retained session");
    const retainedSession = retained.session;
    await act(async () =>
      conversation({ ...retained, session: { ...retainedSession, name: "Runtime rename" } }),
    );
    expect(container.textContent).toContain("Session Runtime rename: Tool read failed.");
    await act(async () => conversation(session("one", "First message", "Extension")));
    expect(document.title).toBe("Renamed — Extension — Goldfinch");
    expect(container.querySelector("h1")?.textContent).toBe("Renamed");
    await act(async () => discovery(discovered()));
    expect(document.title).toBe("First message — Extension — Goldfinch");
    await act(async () => conversation(session("two")));
    expect(document.title).toBe("New session — Goldfinch");
    expect(container.querySelector("h1")?.textContent).toBe("New session");
    await act(async () => conversation({ type: "conversation-state", session: null }));
    expect(document.title).toBe("Goldfinch");
    expect(container.querySelector("h1")?.textContent).toBe("Goldfinch");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    document.title = "";
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  }
});

it("reports a dismissed background deletion failure without selecting that session", async () => {
  vi.mocked(desktopAction).mockRejectedValue(new Error("unavailable"));
  let conversation!: (event: ConversationEvent) => void;
  vi.mocked(subscribeFoundation).mockImplementation(
    (_state, connection, _error, onConversation) => {
      if (!onConversation) throw new Error("Missing conversation subscriber");
      conversation = onConversation;
      connection("connected");
      return () => {};
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      conversation({
        type: "conversation-state",
        session: null,
        background: [
          {
            sessionId: "other",
            cwd: "C:\\project",
            status: "closed",
            idle: false,
            waiting: false,
            inputs: [],
            diagnostics: [{ type: "error", message: "Shutdown failed" }],
          },
        ],
      }),
    );
    await act(async () =>
      conversation({
        type: "conversation-notice",
        sessionId: "other",
        level: "error",
        message: "Deletion failed",
      }),
    );
    expect(toastForeground).toHaveBeenCalledWith(
      "Deletion failed Session: Untitled session",
      "error",
    );
    expect(container.textContent).toContain("Shutdown failed");
    expect(
      container.querySelector("#background-errors-title")?.parentElement?.textContent,
    ).toContain("Session Untitled session");
    expect(document.title).toBe("Goldfinch");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
