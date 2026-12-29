// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { defaultSettings, type FoundationStateEvent, type Settings } from "contracts";
import App from "./App";
import { saveComposerSendKey, subscribeFoundation } from "./platform/foundation";
import { announceForeground } from "./feedback/foreground-announcement";
import { toastForeground } from "./feedback/foreground-toast";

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
}));
vi.mock("./feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  repeatForeground: vi.fn(),
  isForeground: () => true,
}));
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
afterEach(() => vi.clearAllMocks());

function shortcut(target: HTMLElement, key: string, altKey = false) {
  const event = new KeyboardEvent("keydown", { key, altKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

it("saves the toggled mode, reports failures, and leaves the prior mode active", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  vi.mocked(saveComposerSendKey).mockResolvedValueOnce({
    ...defaultSettings,
    composer: { sendKey: "ctrl-enter" },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const row = vi.fn();
    container.addEventListener("keydown", row);
    await act(async () => expect(shortcut(container, "Enter", true).defaultPrevented).toBe(true));
    expect(row).not.toHaveBeenCalled();
    container.removeEventListener("keydown", row);
    expect(saveComposerSendKey).toHaveBeenLastCalledWith(
      "ctrl-enter",
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(announceForeground).toHaveBeenLastCalledWith("Send shortcut saved. Ctrl+Enter sends.");
    vi.mocked(saveComposerSendKey).mockRejectedValueOnce(new Error("Disk full"));
    await act(async () => shortcut(container, "Enter", true));
    expect(saveComposerSendKey).toHaveBeenLastCalledWith(
      "enter",
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Cannot save the send shortcut: Disk full",
      "error",
    );
    await act(async () =>
      container.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Ctrl+Enter: send a message from the editor.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not toggle while Settings is open or queue overlapping saves", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });

  let finish!: (value: typeof defaultSettings) => void;
  vi.mocked(saveComposerSendKey).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => {
      shortcut(container, "Enter", true);
      shortcut(container, "Enter", true);
    });

    expect(saveComposerSendKey).toHaveBeenCalledOnce();
    expect(announceForeground).toHaveBeenLastCalledWith("Wait for the send shortcut to be saved.");
    await act(async () => finish({ ...defaultSettings, composer: { sendKey: "ctrl-enter" } }));
    const settings = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Settings",
    );
    if (!settings) throw new Error("Missing Settings action");
    await act(async () => settings.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) throw new Error("Missing Settings dialog");
    await act(async () => shortcut(dialog, "Enter", true));
    expect(saveComposerSendKey).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not overwrite a newer busy-send setting with a late shortcut response", async () => {
  let stateEvent!: (state: FoundationStateEvent) => void;
  let finish!: (settings: Settings) => void;
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    stateEvent = state;
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  vi.mocked(saveComposerSendKey).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    await act(async () => shortcut(container, "Enter", true));
    await act(async () =>
      stateEvent({
        type: "foundation-state",
        appVersion: "1",
        settings: { ...defaultSettings, composer: { sendKey: "enter", busySend: "followUp" } },
      }),
    );
    await act(async () => finish({ ...defaultSettings, composer: { sendKey: "ctrl-enter" } }));
    const settings = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Settings",
    );
    if (!settings) throw new Error("Missing Settings action");
    await act(async () => settings.click());
    expect(document.querySelector<HTMLSelectElement>("#settings-busy-send")?.value).toBe(
      "followUp",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
