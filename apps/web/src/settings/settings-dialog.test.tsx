// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings, type Settings } from "contracts";
import { SettingsDialog } from "./settings-dialog";
import { loadProviderSetup } from "./providers/provider-api";
import { loadSystemPrompt } from "./system-prompts/system-prompt-api";
import { loadProviderDefaults } from "./providers/defaults/provider-defaults-api";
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

function actions(): SettingsActions {
  return {
    accessibility: vi.fn().mockResolvedValue(undefined),
    composer: vi.fn().mockResolvedValue(undefined),
    storage: vi.fn().mockResolvedValue(undefined),
    logging: vi.fn().mockResolvedValue("sent"),
  };
}

it("clears an invalid setting when it is returned to its saved value", async () => {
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
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const input = document.querySelector<HTMLInputElement>("#preview-words")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    const saved = input.value;
    await act(async () => {
      descriptor.set!.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save reading and navigation").click());
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    await act(async () => button("Save reading and navigation").click());
    expect(document.activeElement).toBe(input);
    await act(async () => {
      descriptor.set!.call(input, saved);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    expect(button("Save reading and navigation").getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).not.toContain("Correct the invalid settings before saving.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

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
          actions={actions()}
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

it("reveals and focuses a hidden invalid setting without changing its enabling option", async () => {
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
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const sound = document.querySelector<HTMLInputElement>("#typing-sound")!;
    const pause = document.querySelector<HTMLInputElement>("#generation-sound-pause")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(pause, "20001");
      pause.dispatchEvent(new Event("input", { bubbles: true }));
      sound.click();
    });
    expect(sound.checked).toBe(false);
    expect(document.querySelector("#generation-sound-pause")).toBeNull();
    await act(async () => button("Save speech and sound").click());
    const revealed = document.querySelector<HTMLInputElement>("#generation-sound-pause")!;
    expect(sound.checked).toBe(false);
    expect(document.activeElement).toBe(revealed);
    expect(revealed.getAttribute("aria-invalid")).toBe("true");
    await act(async () => {
      descriptor.set!.call(revealed, "5");
      revealed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(revealed.isConnected).toBe(true);
    expect(revealed.getAttribute("aria-invalid")).toBe("false");
    expect(sound.checked).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens global provider defaults from Settings without a conversation", async () => {
  const empty = {
    provider: { value: null, source: "none" as const, invalid: false },
    model: { value: null, source: "none" as const, invalid: false },
  };
  vi.mocked(loadProviderDefaults).mockResolvedValue({
    target: { scope: "global" },
    globalPath: "settings.json",
    projectPath: null,
    projectCwd: null,
    projectTrust: null,
    automaticTrustPolicy: null,
    modelContext: "setup",
    revisions: { global: "one", project: null },
    global: empty,
    project: null,
    effective: empty,
    effectiveIfTrusted: null,
    enabledModels: { value: null, source: "none", invalid: false },
    scopeIfTrusted: null,
    effectiveScope: "unrestricted",
    models: [],
  });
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
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    await act(async () => button("Edit default model").click());
    expect(loadProviderDefaults).toHaveBeenCalledWith({ scope: "global" });
    expect(document.body.textContent).toContain("Saved global default");
    await act(async () => button("Close defaults").click());
    expect(document.activeElement).toBe(button("Edit default model"));
    expect(document.body.textContent).toContain("Providers");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("opens global system prompts from Settings without a selected conversation", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "a",
    content: null,
    linked: false,
    activeTrusted: null,
  });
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
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    await act(async () => button("Edit system prompts").click());
    expect(loadSystemPrompt).toHaveBeenCalledWith({ scope: "global", file: "replacement" });
    expect(document.body.textContent).toContain("Missing");
    expect(document.querySelector<HTMLSelectElement>("#prompt-scope")?.options[1]?.disabled).toBe(
      true,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows configured providers in Settings and manages the selected provider", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [
      {
        id: "local",
        name: "Local",
        status: { configured: true, source: "models_json_key" },
        methods: [],
      },
    ],
    flow: null,
  });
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
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    expect(document.body.textContent).toContain("Local (local) — Configured: models.json.");
    const manage = document.querySelector<HTMLButtonElement>('[aria-label="Manage Local (local)"]');
    if (!manage) throw new Error("Missing Manage button");
    await act(async () => manage.click());
    expect(document.querySelector<HTMLSelectElement>("#provider-selection")?.value).toBe("local");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  }
});

it("defaults question presentation to dialog and saves an inline preference", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const handlers = actions();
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

it("opens from Ctrl+, and returns focus, while respecting other modals", async () => {
  const container = document.createElement("div");
  const input = document.createElement("input");
  document.body.append(container, input);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    input.focus();
    const shortcut = new KeyboardEvent("keydown", {
      key: ",",
      code: "Comma",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => input.dispatchEvent(shortcut));
    expect(shortcut.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Settings"));
    expect(button("Save all").getAttribute("aria-disabled")).toBe("true");
    expect(button("Save all").tabIndex).toBe(-1);
    const repeat = new KeyboardEvent("keydown", {
      key: ",",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => document.activeElement?.dispatchEvent(repeat));
    expect(repeat.defaultPrevented).toBe(false);
    await act(async () => button("Close").click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(input);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    input.remove();
  }
});

it("keeps edits on canceled close and discards only after confirmation", async () => {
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
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const field = document.querySelector<HTMLInputElement>("#settings-debug");
    if (!field) throw new Error("Missing debug control");
    await act(async () => field.click());
    expect(button("Save all").getAttribute("aria-disabled")).toBe("false");
    button("Close").focus();
    await act(async () => button("Close").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Discard unsaved settings?",
    );
    expect(document.activeElement).toBe(button("Keep editing"));
    const warning = button("Keep editing").getAttribute("aria-describedby");
    expect(warning).toBeTruthy();
    expect(document.getElementById(warning!)?.textContent).toBe("Unsaved changes will be lost.");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(button("Close"));
    expect(document.querySelector<HTMLInputElement>("#settings-debug")?.checked).toBe(true);
    await act(async () => button("Close").click());
    await act(async () => button("Discard changes").click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button("Settings"));
    await act(async () => button("Settings").click());
    expect(document.querySelector<HTMLInputElement>("#settings-debug")?.checked).toBe(false);
    expect(button("Save all").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps edits when Escape cancels the discard confirmation", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  async function escape() {
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
  }
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={actions()}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const field = document.querySelector<HTMLInputElement>("#settings-debug");
    if (!field) throw new Error("Missing debug control");
    await act(async () => {
      field.focus();
      field.click();
    });
    await escape();
    expect(document.activeElement).toBe(button("Keep editing"));
    await escape();
    expect(document.activeElement).toBe(field);
    expect(document.querySelector<HTMLInputElement>("#settings-debug")?.checked).toBe(true);
    await escape();
    await act(async () => button("Discard changes").click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button("Settings"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("identifies unsaved sections when Save all partly fails", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const save = vi.fn();
  function Example() {
    const [settings, setSettings] = useState<Settings>(defaultSettings);
    const handlers: SettingsActions = {
      ...actions(),
      accessibility: async (action) => {
        save(action.kind);
        if (action.kind === "feedback") throw new Error("Settings changed externally.");
        setSettings((current) => ({ ...current, reading: action.value }));
      },
    };
    return (
      <SettingsDialog
        settings={settings}
        available
        desktopAvailable
        actions={handlers}
        openFile={vi.fn()}
      />
    );
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => button("Settings").click());
    const preview = document.querySelector<HTMLInputElement>("#preview-words");
    const typing = document.querySelector<HTMLInputElement>("#typing-sound");
    const select = document.querySelector<HTMLSelectElement>("#settings-send-key");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!preview || !typing || !select || !descriptor?.set) throw new Error("Missing controls");
    await act(async () => {
      descriptor.set?.call(preview, "80");
      preview.dispatchEvent(new Event("input", { bubbles: true }));
      typing.click();
      select.value = "ctrl-enter";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const saveAll = button("Save all");
    saveAll.focus();
    await act(async () => saveAll.click());
    expect(document.body.textContent).toContain("Settings changed externally.");
    expect(document.body.textContent).toContain("Unsaved: Speech and sound, Composer");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(saveAll);
    expect(saveAll.getAttribute("aria-disabled")).toBe("false");
    expect(document.querySelector<HTMLInputElement>("#typing-sound")?.checked).toBe(false);
    expect(document.querySelector<HTMLSelectElement>("#settings-send-key")?.value).toBe(
      "ctrl-enter",
    );
    expect(save.mock.calls).toEqual([["reading"], ["feedback"]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["Save logging", "Save all"])(
  "keeps focus on %s while saving and after it becomes unavailable",
  async (name) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const save = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    function Example() {
      const [settings, setSettings] = useState<Settings>(defaultSettings);
      return (
        <SettingsDialog
          settings={settings}
          available
          desktopAvailable
          actions={{
            ...actions(),
            logging: async (debug) => {
              save(debug);
              await pending;
              setSettings((current) => ({ ...current, logging: { ...current.logging, debug } }));
              return "sent";
            },
          }}
          openFile={vi.fn()}
        />
      );
    }
    try {
      await act(async () => root.render(<Example />));
      await act(async () => button("Settings").click());
      const field = document.querySelector<HTMLInputElement>("#settings-debug");
      if (!field) throw new Error("Missing debug control");
      await act(async () => field.click());
      const target = button(name);
      target.focus();
      await act(async () => target.click());
      expect(document.activeElement).toBe(target);
      expect(target.getAttribute("aria-disabled")).toBe("true");
      expect(target.tabIndex).toBe(-1);
      await act(async () => target.click());
      expect(save).toHaveBeenCalledTimes(1);
      await act(async () => finish());
      expect(document.activeElement).toBe(target);
      expect(target.getAttribute("aria-disabled")).toBe("true");
      expect(target.tabIndex).toBe(-1);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("does not take focus back if the user moves it while a save is pending", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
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
          actions={{
            ...actions(),
            logging: async () => {
              await pending;
              return "sent";
            },
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    const field = document.querySelector<HTMLInputElement>("#settings-debug");
    if (!field) throw new Error("Missing debug control");
    await act(async () => field.click());
    button("Save logging").focus();
    await act(async () => button("Save logging").click());
    button("Open logs").focus();
    await act(async () => finish());
    expect(document.activeElement).toBe(button("Open logs"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
