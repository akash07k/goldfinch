// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import {
  defaultSettings,
  type ComposerBusySend,
  type ComposerSendKey,
  type Settings,
} from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { chooseSessionStorageFolder } from "../platform/platform";
import { SettingsDialog } from "./settings-dialog";
import type { SettingsActions } from "./use-settings-draft";

vi.mock("./settings-api", () => ({ loadSoundThemes: vi.fn().mockResolvedValue([]) }));
vi.mock("./providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../platform/platform", () => ({ chooseSessionStorageFolder: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.clearAllMocks());

function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === name || item.getAttribute("aria-label") === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

function TestSettings({
  initial = defaultSettings,
  saveComposer = async () => {},
  saveStorage = async () => {},
}: {
  initial?: Settings;
  saveComposer?: (value: ComposerSendKey, busySend?: ComposerBusySend) => Promise<void>;
  saveStorage?: (value: string[]) => Promise<void>;
}) {
  const [settings, setSettings] = useState(initial);
  const actions: SettingsActions = {
    accessibility: async () => {},
    composer: async (value, busySend) => {
      if (busySend) await saveComposer(value, busySend);
      else await saveComposer(value);
      setSettings((current) => ({
        ...current,
        composer: { ...current.composer, sendKey: value, ...(busySend && { busySend }) },
      }));
    },
    storage: async (value) => {
      await saveStorage(value);
      setSettings((current) => ({ ...current, sessionRoots: value }));
    },
    logging: async () => "sent",
  };
  return (
    <SettingsDialog
      settings={settings}
      available
      desktopAvailable
      actions={actions}
      openFile={vi.fn()}
    />
  );
}

it("keeps a failed send shortcut and saves it on retry", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Settings changed"))
    .mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<TestSettings saveComposer={save} />));
    await act(async () => button("Settings").click());
    const select = document.querySelector<HTMLSelectElement>("#settings-send-key");
    if (!select) throw new Error("Missing send shortcut");
    await act(async () => {
      select.value = "ctrl-enter";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Save composer").click());
    expect(document.body.textContent).toContain("Settings changed");
    expect(select.value).toBe("ctrl-enter");
    expect(toastForeground).toHaveBeenCalledWith("Cannot save Composer: Settings changed", "error");
    await act(async () => button("Save composer").click());
    expect(save).toHaveBeenLastCalledWith("ctrl-enter");
    expect(toastForeground).toHaveBeenCalledWith("Composer settings saved.", "success");
    expect(button("Save composer").getAttribute("aria-disabled")).toBe("true");
    expect(select.value).toBe("ctrl-enter");
    await act(async () => {
      select.value = "enter";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Save composer").click());
    expect(save).toHaveBeenLastCalledWith("enter");
    expect(toastForeground).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("retains a failed busy-send edit and retries without changing the send shortcut", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Settings changed"))
    .mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <TestSettings
          initial={{ ...defaultSettings, composer: { sendKey: "ctrl-enter" } }}
          saveComposer={save}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const select = document.querySelector<HTMLSelectElement>("#settings-busy-send");
    if (!select) throw new Error("Missing busy-send default");
    expect(select.value).toBe("steer");
    await act(async () => {
      select.value = "followUp";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Save composer").click());
    expect(document.body.textContent).toContain("Settings changed");
    expect(toastForeground).toHaveBeenCalledWith("Cannot save Composer: Settings changed", "error");
    expect(select.value).toBe("followUp");
    await act(async () => button("Save composer").click());
    expect(save).toHaveBeenLastCalledWith("ctrl-enter", "followUp");
    expect(select.value).toBe("followUp");
    expect(button("Save composer").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("retains a failed session-storage edit and saves it on retry", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Settings changed"))
    .mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<TestSettings saveStorage={save} />));
    await act(async () => button("Settings").click());
    const textarea = document.querySelector<HTMLTextAreaElement>("#session-roots");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!textarea || !descriptor?.set) throw new Error("Missing session storage input");
    await act(async () => {
      descriptor.set?.call(textarea, "C:\\sessions\nD:\\archive");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save session storage").click());
    expect(document.body.textContent).toContain("Settings changed");
    expect(textarea.value).toBe("C:\\sessions\nD:\\archive");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot save Session storage: Settings changed",
      "error",
    );
    await act(async () => button("Save session storage").click());
    expect(save).toHaveBeenLastCalledWith(["C:\\sessions", "D:\\archive"]);
    expect(toastForeground).toHaveBeenCalledWith("Session storage saved.", "success");
    expect(button("Save session storage").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("preserves picker, duplicate, removal, and focus behavior in Settings", async () => {
  vi.mocked(chooseSessionStorageFolder)
    .mockResolvedValueOnce("c:\\sessions\\")
    .mockResolvedValueOnce("D:\\archive")
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("Picker unavailable"));
  const save = vi.fn().mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <TestSettings
          initial={{ ...defaultSettings, sessionRoots: ["C:\\sessions"] }}
          saveStorage={save}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    await act(async () => button("Add session storage folder").click());
    expect(document.body.textContent).toContain("already listed");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot add session storage folder: This folder is already listed.",
      "error",
    );
    vi.mocked(announceForeground).mockClear();
    await act(async () => button("Add session storage folder").click());
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
      "Session storage folder added to the draft. Save session storage to keep it.",
    );
    expect(document.querySelector<HTMLTextAreaElement>("#session-roots")?.value).toBe(
      "C:\\sessions\nD:\\archive",
    );
    vi.mocked(announceForeground).mockClear();
    await act(async () => button("Add session storage folder").click());
    expect(announceForeground).not.toHaveBeenCalled();
    await act(async () => button("Add session storage folder").click());
    expect(document.body.textContent).toContain("Picker unavailable");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot add session storage folder: Picker unavailable",
      "error",
    );
    await act(async () => {
      button("Remove C:\\sessions").focus();
      button("Remove C:\\sessions").click();
    });
    expect(document.activeElement).toBe(button("Remove D:\\archive"));
    expect(announceForeground).toHaveBeenCalledWith(
      "Session storage folder removed from the draft. Save session storage to keep the change.",
    );
    expect(document.querySelector<HTMLTextAreaElement>("#session-roots")?.value).toBe(
      "D:\\archive",
    );
    expect(save).not.toHaveBeenCalled();
    await act(async () => button("Save session storage").click());
    expect(save).toHaveBeenCalledWith(["D:\\archive"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps Settings open while the folder picker is pending", async () => {
  let resolvePicker!: (value: string | null) => void;
  vi.mocked(chooseSessionStorageFolder).mockReturnValueOnce(
    new Promise((resolve) => {
      resolvePicker = resolve;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<TestSettings />));
    await act(async () => button("Settings").click());
    await act(async () => button("Add session storage folder").click());
    expect(unavailable(button("Close"))).toBe(true);
    expect(button("Save all").getAttribute("aria-disabled")).toBe("true");
    await act(async () => button("Add session storage folder").click());
    expect(chooseSessionStorageFolder).toHaveBeenCalledTimes(1);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => resolvePicker("D:\\archive"));
    expect(document.querySelector<HTMLTextAreaElement>("#session-roots")?.value).toBe(
      "D:\\archive",
    );
    expect(unavailable(button("Close"))).toBe(false);
    await act(async () => button("Close").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Discard unsaved settings?",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
