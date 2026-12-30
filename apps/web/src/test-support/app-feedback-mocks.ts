import { vi } from "vite-plus/test";

vi.mock("../platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
}));
vi.mock("../platform/platform", () => ({
  desktopAction: vi.fn().mockRejectedValue(new Error("unavailable")),
  desktopVersion: vi.fn().mockResolvedValue("1.2.3"),
  checkUpdates: vi.fn().mockResolvedValue({ status: "no-update" }),
  desktopStatus: vi.fn().mockResolvedValue([]),
  hasDesktop: vi.fn().mockReturnValue(false),
  chooseWorkingDirectory: vi.fn(),
}));
vi.mock("../feedback/feedback-connection", () => ({
  connectFeedback: vi.fn(),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
vi.mock("../conversation/conversation", () => ({
  loadConversationSelection: vi.fn().mockResolvedValue(null),
  loadSessionVisits: vi.fn().mockResolvedValue([]),
  openConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("../sessions/navigation/session-discovery", () => ({
  saveSessionRoots: vi.fn(),
  renameSession: vi.fn(),
}));
vi.mock("../settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  loadPiProfile: vi.fn().mockResolvedValue({
    choice: { kind: "shared" },
    activeDirectory: "C:\\profile",
    environmentOverride: false,
    pendingRestart: false,
  }),
  saveAccessibility: vi.fn(),
}));
vi.mock("../settings/local-network/local-network-api", () => ({
  loadLocalNetwork: vi.fn(async () => ({
    preference: { enabled: false, port: 4771 },
    active: false,
    urls: [],
    connected: 0,
  })),
  saveLocalNetwork: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
