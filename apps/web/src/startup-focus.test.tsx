// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings, type ConversationEvent, type InputRequest } from "contracts";
import App from "./App";
import { loadConversationSelection } from "./conversation/conversation";
import { subscribeFoundation } from "./platform/foundation";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
  saveNavigation: vi.fn(),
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
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each(["default", "user", "preexisting", "dialog", "toast"] as const)(
  "handles startup focus without overriding %s",
  async (scenario) => {
    let emit!: (event: ConversationEvent) => void;
    vi.mocked(subscribeFoundation).mockImplementation(
      (_state, connection, _error, conversation) => {
        if (!conversation) throw new Error("Missing conversation subscriber");
        emit = conversation;
        connection("connected");
        return () => {};
      },
    );
    vi.mocked(loadConversationSelection).mockResolvedValue({
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      persistence: "persisted",
      draft: "",
    });
    const input: InputRequest = {
      id: "trust",
      sessionId: "session",
      method: "project-trust",
      title: "Trust this project?",
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const external = document.createElement("button");
    const toasts = document.createElement("div");
    toasts.dataset.slot = "toast-viewport";
    toasts.innerHTML = '<div role="dialog">Saved.</div>';
    if (scenario === "toast") document.body.append(toasts);
    if (scenario === "preexisting") {
      document.body.append(external);
      external.focus();
    }
    try {
      await act(async () => root.render(<App />));
      if (scenario === "preexisting") external.blur();
      if (scenario === "user") {
        const help = [...container.querySelectorAll("button")].find(
          (item) => item.textContent === "Help",
        );
        if (!help) throw new Error("Missing help button");
        await act(async () => {
          help.focus();
          help.blur();
        });
      }
      await act(async () =>
        emit({
          type: "conversation-state",
          session: {
            sessionId: "session",
            cwd: "C:\\project",
            sessionFile: "C:\\session.jsonl",
            status: "ready",
            idle: true,
            inputs: scenario === "dialog" ? [input] : [],
            diagnostics: [],
            entries: [],
          },
        }),
      );
      await vi.waitFor(() => expect(container.querySelector("#conversation-draft")).not.toBeNull());
      const editor = container.querySelector("#conversation-draft");
      if (scenario === "default" || scenario === "toast")
        expect(document.activeElement).toBe(editor);
      if (scenario === "user" || scenario === "preexisting")
        expect(document.activeElement).not.toBe(editor);
      if (scenario === "dialog") {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        await vi.waitFor(() => expect(dialog?.contains(document.activeElement)).toBe(true));
        expect(document.activeElement).not.toBe(editor);
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      external.remove();
      toasts.remove();
      vi.clearAllMocks();
    }
  },
);

it("applies saved transcript reading preferences to the open conversation", async () => {
  let emit!: (event: ConversationEvent) => void;
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    if (!conversation) throw new Error("Missing conversation subscriber");
    emit = conversation;
    state({
      type: "foundation-state",
      appVersion: "1",
      settings: {
        ...defaultSettings,
        reading: { transcriptLoadSize: 2, headingLevels: "authored" },
      },
    });
    connection("connected");
    return () => {};
  });
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted",
    draft: "",
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      emit({
        type: "conversation-state",
        session: {
          sessionId: "session",
          cwd: "C:\\project",
          sessionFile: "C:\\session.jsonl",
          status: "ready",
          idle: true,
          inputs: [],
          diagnostics: [],
          transcriptWindow: { anchor: "message-3", before: "message-1", limit: 2 },
          entries: Array.from({ length: 2 }, (_, index) => ({
            id: `message-${index + 2}`,
            entry: {
              type: "message",
              message: { role: "user", content: `# Message ${index + 2}` },
            },
          })),
        },
      }),
    );
    expect(container.querySelectorAll("[data-message-id]")).toHaveLength(2);
    expect(
      [...container.querySelectorAll("[data-message-id] h1")].map((item) => item.textContent),
    ).toEqual(["Message 2", "Message 3"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
