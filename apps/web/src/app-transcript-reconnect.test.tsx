// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings, type ConversationEvent } from "contracts";
import App from "./App";
import { subscribeFoundation } from "./platform/foundation";
import {
  loadConversationSelection,
  openConversation,
  stopConversation,
} from "./conversation/conversation";
import { announceForeground } from "./feedback/foreground-announcement";

vi.mock("./platform/foundation", () => ({ subscribeFoundation: vi.fn() }));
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
vi.mock("./feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("./feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("announces a manual transcript reconnect and keeps focus", async () => {
  let emit!: (event: ConversationEvent) => void;
  let invalid!: () => void;
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(subscribeFoundation).mockImplementation(
    (state, connection, _error, conversation, invalidConversation) => {
      if (!conversation || !invalidConversation) throw new Error("Missing conversation subscriber");
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
      connection("connected");
      emit = conversation;
      invalid = invalidConversation;
      return () => {};
    },
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => invalid());
    const reconnect = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reconnect transcript",
    );
    if (!reconnect) throw new Error("Missing reconnect button");
    reconnect.focus();
    await act(async () => reconnect.click());
    expect(announceForeground).not.toHaveBeenCalledWith("Transcript reconnected.");
    await act(async () => emit({ type: "conversation-state", session: null }));
    expect(announceForeground).toHaveBeenCalledWith("Transcript reconnected.");
    expect(reconnect.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      container.querySelector('section[aria-labelledby="conversation-title"]'),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps the model field and its focus place across a lost connection", async () => {
  let connect!: Parameters<typeof subscribeFoundation>[1];
  let emit!: (event: ConversationEvent) => void;
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    connect = connection;
    emit = conversation!;
    return () => {};
  });

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      emit({
        type: "conversation-state",
        session: {
          sessionId: "one",
          cwd: "C:\\project",
          status: "ready",
          idle: true,
          inputs: [],
          diagnostics: [],
          entries: [],
        },
      }),
    );
    const model = container.querySelector<HTMLInputElement>("#session-model")!;
    model.focus();
    await act(async () => connect("reconnecting"));
    expect(model.disabled).toBe(true);
    expect(document.activeElement).toBe(
      container.querySelector('section[aria-labelledby="conversation-title"]'),
    );
    const recovery = () => container.querySelector("#session-connection-recovery")?.textContent;
    expect(recovery()).toBe("Connection lost. Reconnecting.");
    await act(async () => connect("connecting"));
    expect(recovery()).toBe("Connecting.");
    await act(async () => connect("connected"));
    expect(container.querySelector("#session-model")).toBe(model);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("clears session controls when the last conversation tab is closed", async () => {
  let emit!: (event: ConversationEvent) => void;
  const saved = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    persistence: "persisted" as const,
    draft: "draft",
  };
  vi.mocked(loadConversationSelection).mockResolvedValue(saved);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "one" });
  vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    emit = conversation!;
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container, [saved]);
  try {
    await act(async () => root.render(<App />));
    await act(async () =>
      emit({
        type: "conversation-state",
        session: {
          sessionId: "one",
          cwd: saved.cwd,
          sessionFile: saved.sessionFile,
          status: "ready",
          idle: true,
          inputs: [],
          diagnostics: [],
          entries: [],
        },
      }),
    );
    expect(container.querySelector("#session-model")).not.toBeNull();
    const tab = container.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    await act(async () =>
      tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
    );
    expect(container.querySelector("#session-model")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Goldfinch");
    expect(stopConversation).not.toHaveBeenCalled();
    expect(root.store.load(saved.sessionFile)?.draft).toBe("draft");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
