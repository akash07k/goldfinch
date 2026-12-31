// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "./test-support/unavailable";
import { defaultSettings, type ConversationEvent } from "contracts";
import App from "./App";
import { subscribeFoundation } from "./platform/foundation";
import { loadConversationSelection } from "./conversation/conversation";
import { toastForeground } from "./feedback/foreground-toast";
import { savePiProfile } from "./settings/settings-api";
import { openMainMenuAction } from "./test-support/main-menu";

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
vi.mock("./feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./questions/question-recovery-api", () => ({
  loadQuestionRecovery: vi.fn().mockResolvedValue({ records: [], unreadable: 0 }),
  dismissQuestionRecovery: vi.fn(),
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
  loadPiProfile: vi.fn().mockResolvedValue({
    choice: { kind: "shared" },
    activeDirectory: "C:\\profile",
    environmentOverride: false,
    pendingRestart: false,
  }),
  saveAccessibility: vi.fn(),
  savePiProfile: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it.each(["saved", "changed"] as const)(
  "handles a Pi profile response when its selection was %s",
  async (result) => {
    let emit!: (event: ConversationEvent) => void;
    vi.mocked(loadConversationSelection).mockResolvedValue(null);
    vi.mocked(subscribeFoundation).mockImplementation((state, connection, _error, conversation) => {
      if (!conversation) throw new Error("Missing conversation subscriber");
      emit = conversation;
      state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
      connection("connected");
      return () => {};
    });
    vi.mocked(savePiProfile).mockResolvedValueOnce({
      choice: { kind: result === "saved" ? "managed" : "shared" },
      activeDirectory: "C:\\profile",
      environmentOverride: false,
      pendingRestart: result === "saved",
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<App />));
      await act(async () => emit({ type: "conversation-state", session: null }));
      await openMainMenuAction(container, "Tools", "Settings");
      const select = document.querySelector<HTMLSelectElement>("#pi-profile");
      const save = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Save pi profile",
      );
      if (!select || !save) throw new Error("Missing profile controls");
      await act(async () => {
        select.value = "managed";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => save.click());
      expect(savePiProfile).toHaveBeenCalledWith({ kind: "managed" });
      expect(select.value).toBe("managed");
      if (result === "saved") {
        expect(unavailable(save)).toBe(true);
      } else {
        expect(toastForeground).toHaveBeenCalledWith(
          expect.stringContaining("The Pi profile changed while saving"),
          "error",
        );
        expect(unavailable(save)).toBe(false);
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);
