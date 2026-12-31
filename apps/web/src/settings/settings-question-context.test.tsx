// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import { SettingsDialog } from "./settings-dialog";
import type { SettingsActions } from "./use-settings-draft";

vi.mock("./settings-api", () => ({ loadSoundThemes: vi.fn().mockResolvedValue(["Ocean"]) }));
vi.mock("./providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./system-prompts/system-prompt-api", () => ({
  loadSystemPrompt: vi.fn(),
  changeSystemPrompt: vi.fn(),
}));
vi.mock("./providers/defaults/provider-defaults-api", () => ({
  loadProviderDefaults: vi.fn(),
  saveProviderDefaults: vi.fn(),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../platform/platform", () => ({
  chooseSessionStorageFolder: vi.fn(),
  hasDesktop: () => false,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function createActions(): SettingsActions {
  return {
    accessibility: vi.fn().mockResolvedValue(undefined),
    composer: vi.fn().mockResolvedValue(undefined),
    storage: vi.fn().mockResolvedValue(undefined),
    logging: vi.fn().mockResolvedValue("sent"),
  };
}

function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("saves the selected question context default", async () => {
  const actions = createActions();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={actions}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const select = document.querySelector<HTMLSelectElement>("#settings-question-context");
    if (!select) throw new Error("Missing question context setting.");
    expect(select.value).toBe("expanded");
    await act(async () => {
      select.value = "collapsed";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Save composer").click());
    expect(actions.composer).toHaveBeenCalledWith("enter", undefined, undefined, undefined, false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("defaults question presentation to dialog and saves an inline preference", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const handlers = createActions();
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={handlers}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const select = document.querySelector<HTMLSelectElement>("#settings-question-presentation");
    if (!select) throw new Error("Missing question presentation control");
    expect(select.value).toBe("modal");
    await act(async () => {
      select.value = "inline";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Save all").click());
    expect(handlers.composer).toHaveBeenCalledWith("enter", undefined, "inline");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
