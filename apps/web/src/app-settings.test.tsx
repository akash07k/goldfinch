// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "./test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import App from "./App";
import { saveDebug, subscribeFoundation } from "./platform/foundation";
import { toastForeground } from "./feedback/foreground-toast";
import { saveAccessibility } from "./settings/settings-api";
import { desktopAction, desktopStatus, desktopVersion, hasDesktop } from "./platform/platform";
import { setRemoteMode } from "./platform/http";

vi.mock("./platform/foundation", () => ({
  subscribeFoundation: vi.fn(),
  saveDebug: vi.fn(),
  saveComposerSendKey: vi.fn(),
}));
vi.mock("./platform/platform", () => ({
  desktopAction: vi.fn().mockRejectedValue(new Error("unavailable")),
  desktopStatus: vi.fn(),
  desktopVersion: vi.fn(),
  checkUpdates: vi.fn().mockResolvedValue({ status: "no-update" }),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  openProviderUrl: vi.fn(),
  hasDesktop: vi.fn().mockReturnValue(false),
  chooseSessionStorageFolder: vi.fn(),
}));
vi.mock("./conversation/conversation", () => ({
  loadConversationSelection: vi.fn().mockResolvedValue(null),
  loadSessionVisits: vi.fn().mockResolvedValue([]),
  openConversation: vi.fn(),
  stopConversation: vi.fn(),
  respondToInput: vi.fn(),
}));
vi.mock("./feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./settings/settings-api", () => ({
  loadSoundThemes: vi.fn().mockResolvedValue([]),
  saveAccessibility: vi.fn(),
}));
vi.mock("./settings/providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.clearAllMocks());

it("groups main actions into a keyboard-operable toolbar and returns focus", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const toolbar = container.querySelector<HTMLElement>(
      '[role="toolbar"][aria-label="Main actions"]',
    );
    if (!toolbar) throw new Error("Missing main actions toolbar");
    const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Keyboard shortcuts",
      "Provider management",
      "Settings",
      "Updates",
      "Connections",
    ]);
    expect(buttons.filter((button) => button.tabIndex === 0)).toEqual([buttons[0]]);
    await act(async () => {
      buttons[0].focus();
      buttons[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[1]);
    await act(async () => buttons[1].click());
    const dialog = document.querySelector('[role="dialog"]');
    const close = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (button) => button.textContent === "Close",
    );
    if (!close) throw new Error("Missing provider dialog close action");
    await act(async () => close.click());
    expect(document.activeElement).toBe(buttons[1]);
    await act(async () =>
      buttons[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[2]);
    expect(buttons.filter((button) => button.tabIndex === 0)).toEqual([buttons[2]]);
    await act(async () => buttons[2].click());
    const settingsClose = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent === "Close");
    if (!settingsClose) throw new Error("Missing Settings close action");
    await act(async () => settingsClose.click());
    expect(document.activeElement).toBe(buttons[2]);
    await act(async () =>
      buttons[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[3]);
    await act(async () =>
      buttons[3].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[4]);
    await act(async () =>
      buttons[4].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[3]);
    await act(async () =>
      buttons[3].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[2]);
    await act(async () =>
      buttons[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[1]);
    await act(async () =>
      buttons[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(document.activeElement).toBe(buttons[0]);
    await act(async () => buttons[0].click());
    const shortcutsClose = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent === "Close");
    if (!shortcutsClose) throw new Error("Missing shortcuts close action");
    await act(async () => shortcutsClose.click());
    expect(document.activeElement).toBe(buttons[0]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens the desktop updater from the menu and labels its separate backend version", async () => {
  setRemoteMode(true);
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(desktopAction).mockResolvedValue(undefined);
  vi.mocked(desktopStatus).mockResolvedValue([]);
  vi.mocked(desktopVersion).mockResolvedValue("3.0.0");
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "2.0.0", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const trigger = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Updates",
    );
    if (!trigger) throw new Error("Missing Updates menu");
    await act(async () => trigger.click());
    const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Desktop updates (D)",
    );
    if (!action) throw new Error("Missing desktop update action");
    await act(async () => action.click());
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Desktop version 3.0.0");
      expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
        "Connected backend version 2.0.0",
      );
      expect(document.body.textContent).toContain(
        "Select Local before installing a desktop update.",
      );
      expect(document.activeElement?.textContent).toBe("Desktop updates");
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.mocked(desktopAction).mockRejectedValue(new Error("unavailable"));
    setRemoteMode(false);
  }
});

it("warns before a browser leaves while Settings has unsaved changes", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const settings = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Settings",
    );
    if (!settings) throw new Error("Missing Settings action");
    await act(async () => settings.click());
    const debug = document.querySelector<HTMLInputElement>("#settings-debug");
    if (!debug) throw new Error("Missing debug control");
    await act(async () => debug.click());
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("warns a browser after the connected backend version changes, not on ordinary reconnect", async () => {
  let sendState: Parameters<typeof subscribeFoundation>[0] | undefined;
  let sendConnection: Parameters<typeof subscribeFoundation>[1] | undefined;
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    sendState = state;
    sendConnection = connection;
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    if (!sendState || !sendConnection) throw new Error("Missing foundation subscription");
    await act(async () => {
      sendConnection?.("reconnecting");
      sendConnection?.("connected");
      sendState?.({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    });
    expect(container.textContent).not.toContain("The connected backend version changed.");
    await act(async () => {
      sendConnection?.("reconnecting");
      sendConnection?.("connected");
      sendState?.({ type: "foundation-state", appVersion: "2", settings: defaultSettings });
    });
    expect(container.textContent).toContain("The connected backend version changed.");
    const review = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Review reload",
    );
    if (!review) throw new Error("Missing reload review action");
    await act(async () => review.click());
    expect(document.body.textContent).toContain("Save or copy unsent work");
    expect(document.activeElement?.textContent).toBe("Keep working");
    const keepWorking = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Keep working",
    );
    if (!keepWorking) throw new Error("Missing keep working action");
    await act(async () =>
      keepWorking.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("The connected backend version changed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports a native logging failure without a success Toast", async () => {
  vi.mocked(saveDebug).mockResolvedValue({
    settings: { ...defaultSettings, logging: { debug: true } },
    nativeLogLevel: "failed",
  });
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<App />));
    const settings = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Settings",
    );
    if (!settings) throw new Error("Missing Settings action");
    await act(async () => settings.click());
    const debug = document.querySelector<HTMLInputElement>("#settings-debug");
    const save = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Save logging",
    );
    if (!debug || !save) throw new Error("Missing debug controls");
    await act(async () => debug.click());
    await act(async () => save.click());
    expect(document.body.textContent).toContain("native logging level could not be updated");
    expect(toastForeground).toHaveBeenCalledWith(
      "Settings were saved, but the native logging level could not be updated.",
      "warning",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("applies a saved reading preference and retains it after reopening Settings", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  vi.mocked(saveAccessibility).mockResolvedValue({
    ...defaultSettings,
    reading: { previewWordLimit: 80 },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const item = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === text,
    );
    if (!item) throw new Error(`Missing button: ${text}`);
    return item;
  };
  try {
    await act(async () => root.render(<App />));
    await act(async () => button("Settings").click());
    const preview = document.querySelector<HTMLInputElement>("#preview-words");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!preview || !descriptor?.set) throw new Error("Missing preview control");
    await act(async () => {
      descriptor.set?.call(preview, "80");
      preview.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save reading and navigation").click());
    expect(saveAccessibility).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "reading",
        value: expect.objectContaining({ previewWordLimit: 80 }),
      }),
    );
    await act(async () => button("Close").click());
    await act(async () => button("Settings").click());
    expect(document.querySelector<HTMLInputElement>("#preview-words")?.value).toBe("80");
    expect(button("Save all").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens provider setup without a session from the toolbar and from Settings without losing drafts", async () => {
  vi.mocked(subscribeFoundation).mockImplementation((state, connection) => {
    state({ type: "foundation-state", appVersion: "1", settings: defaultSettings });
    connection("connected");
    return () => {};
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (parent: ParentNode, text: string) => {
    const found = [...parent.querySelectorAll("button")].find((item) => item.textContent === text);
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  try {
    await act(async () => root.render(<App />));
    await act(async () => button(container, "Provider management").click());
    let dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].textContent).toContain("Configured providers");
    await act(async () => button(dialogs[0], "Close").click());
    await act(async () => button(container, "Settings").click());
    const debug = document.querySelector<HTMLInputElement>("#settings-debug");
    if (!debug) throw new Error("Missing debug control");
    await act(async () => debug.click());
    const settings = document.querySelector('[role="dialog"]');
    if (!settings) throw new Error("Missing Settings dialog");
    await act(async () => button(settings, "Add provider").click());
    dialogs = document.querySelectorAll('[role="dialog"]');
    expect(dialogs).toHaveLength(2);
    expect(dialogs[1].textContent).toContain("Provider management");
    expect(dialogs[1].querySelector("#provider-selection")).not.toBeNull();
    await act(async () => button(dialogs[1], "Close").click());
    expect(document.querySelector<HTMLInputElement>("#settings-debug")?.checked).toBe(true);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
