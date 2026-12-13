// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationEvent } from "contracts";
import App from "./App";
import { subscribeFoundation, type Connection } from "./platform/foundation";
import { loadConversationSelection } from "./conversation/conversation";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
}));
vi.mock("./platform/platform", () => ({
  desktopAction: vi.fn().mockRejectedValue(new Error("unavailable")),
  desktopStatus: vi.fn(),
  hasDesktop: () => false,
  chooseWorkingDirectory: vi.fn(),
}));
vi.mock("./conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn().mockResolvedValue([]),
  openConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("./feedback/remote-sounds", () => {
  const play = vi.fn().mockResolvedValue(undefined);
  return { createRemoteSoundPlayer: () => ({ play, close: vi.fn(), enable: play }) };
});
vi.mock("./sessions/navigation/session-discovery", () => ({
  saveSessionRoots: vi.fn(),
  renameSession: vi.fn(),
}));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("updates the selected session's context estimate and restores it from a reconnect snapshot", async () => {
  let emit!: (event: ConversationEvent) => void;
  let connectionChanged!: (connection: Connection) => void;
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted",
    draft: "",
  });
  vi.mocked(subscribeFoundation).mockImplementation((_state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    emit = conversation;
    connectionChanged = connection;
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: false,
    contextUsage: { tokens: 100, contextWindow: 1000, percent: 10 },
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  try {
    await act(async () => root.render(<App />));
    await act(async () => emit({ type: "conversation-state", session }));
    expect(container.textContent).toContain("Context usage 10 percent");
    await act(async () =>
      emit({
        type: "conversation-context-usage",
        sessionId: "other",
        contextUsage: { tokens: 900, contextWindow: 1000, percent: 90 },
      }),
    );
    expect(container.textContent).toContain("Context usage 10 percent");
    await act(async () =>
      emit({
        type: "conversation-context-usage",
        sessionId: "session",
        contextUsage: { tokens: 250, contextWindow: 1000, percent: 25 },
      }),
    );
    expect(container.textContent).toContain("Context usage 25 percent");
    await act(async () => connectionChanged("reconnecting"));
    await act(async () =>
      emit({
        type: "conversation-context-usage",
        sessionId: "session",
        contextUsage: { tokens: 300, contextWindow: 1000, percent: 30 },
      }),
    );
    expect(container.textContent).toContain("Context usage 25 percent");
    await act(async () => {
      connectionChanged("connected");
      emit({
        type: "conversation-state",
        session: { ...session, contextUsage: { tokens: 400, contextWindow: 1000, percent: 40 } },
      });
    });
    expect(container.textContent).toContain("Context usage 40 percent");
    await act(async () =>
      emit({ type: "conversation-context-usage", sessionId: "session", contextUsage: null }),
    );
    expect(container.textContent).toContain("Context usage and estimated tokens unavailable");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
