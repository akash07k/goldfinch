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

function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("stops a sound preview when Settings closes", async () => {
  const stopped = vi.fn();
  class AudioFixture {
    state = "running";
    destination = {};
    async resume() {}
    createBuffer(_channels: number, count: number) {
      return { getChannelData: () => new Float32Array(count) };
    }
    createBufferSource() {
      return {
        buffer: null,
        onended: null,
        connect() {},
        disconnect() {},
        start() {},
        stop: stopped,
      };
    }
    async close() {
      this.state = "closed";
    }
  }
  vi.stubGlobal("AudioContext", AudioFixture);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ data: null })),
  );
  const actions: SettingsActions = {
    accessibility: vi.fn().mockResolvedValue(undefined),
    composer: vi.fn().mockResolvedValue(undefined),
    storage: vi.fn().mockResolvedValue(undefined),
    logging: vi.fn().mockResolvedValue("sent"),
  };
  const container = document.createElement("div");
  document.body.append(container);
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
    await act(async () => button("Preview thinking sound").click());
    expect(button("Stop thinking sound")).toBeTruthy();
    await act(async () => button("Close").click());
    expect(stopped).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
