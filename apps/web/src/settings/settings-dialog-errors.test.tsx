// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { defaultSettings } from "contracts";
import { toastForeground } from "../feedback/foreground-toast";
import { installQuitDraftBridge } from "../platform/quit-draft";
import { setRemoteMode, HttpError } from "../platform/http";
import { SettingsDialog } from "./settings-dialog";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../platform/platform", () => ({
  chooseSessionStorageFolder: vi.fn(),
  checkUpdates: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
}));
vi.mock("./settings-api", () => ({
  loadSoundThemes: vi.fn().mockRejectedValue(new Error("Cannot read sounds.")),
}));
vi.mock("./providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn(),
}));
vi.mock("./system-prompts/system-prompt-api", () => ({
  loadSystemPrompt: vi.fn(),
  changeSystemPrompt: vi.fn(),
}));
vi.mock("./providers/defaults/provider-defaults-api", () => ({
  loadProviderDefaults: vi.fn(),
  saveProviderDefaults: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps update actions out of Settings", async () => {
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
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
      "Install and restart",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("identifies backend-owned settings files while using a remote desktop connection", async () => {
  setRemoteMode(true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const openFile = vi.fn();
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={{
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={openFile}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    expect(unavailable(button("Open logs"))).toBe(true);
    expect(unavailable(button("Open settings file"))).toBe(true);
    expect(document.body.textContent).toContain(
      "Open the backend's logs and settings on the backend machine.",
    );
    const networkHeading = document.querySelector("#remote-network-heading")!;
    expect(networkHeading.textContent).toBe("Local network access");
    expect(networkHeading.parentElement?.textContent).toContain("Switch to Local");
    expect(openFile).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
  }
});

it("blocks Quit for unsaved Settings and pauses editing during a clean Quit", async () => {
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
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
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    const select = document.querySelector<HTMLSelectElement>("#settings-send-key")!;
    const original = select.value;
    await act(async () => {
      select.value = original === "enter" ? "ctrl-enter" : "enter";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "dirty" })),
    );
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        "dirty",
        "Save or discard unsaved settings before quitting.",
        [],
      ),
    );
    expect(unavailable(select)).toBe(true);
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "dirty" })),
    );
    expect(unavailable(select)).toBe(false);
    await act(async () => {
      select.value = original;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "clean" })),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("clean", null, []));
    expect(unavailable(select)).toBe(true);
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "clean" })),
    );
    expect(unavailable(select)).toBe(false);
  } finally {
    dispose();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a discovery error visible when the dialog is closed", async () => {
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
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain("Cannot read sounds.");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Sound themes: Cannot read sounds.", "error");
    const settings = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Settings",
    );
    if (!settings) throw new Error("Missing Settings action");
    await act(async () => settings.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Cannot read sounds.");
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("focuses a retained invalid reading value without enabling relative time", async () => {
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
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    await act(async () =>
      document.querySelector<HTMLInputElement>("#preview-clock-with-relative")!.click(),
    );
    await act(async () =>
      document.querySelector<HTMLInputElement>("#preview-clock-exclude-recent")!.click(),
    );
    const hours = document.querySelector<HTMLInputElement>("#preview-clock-recent-hours")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(hours, "");
      hours.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector<HTMLInputElement>("#preview-relative")!.click();
    });
    await act(async () => button("Save reading and navigation").click());
    const revealed = document.querySelector<HTMLInputElement>("#preview-clock-recent-hours")!;
    expect(document.activeElement).toBe(revealed);
    expect(document.querySelector<HTMLInputElement>("#preview-relative")!.checked).toBe(false);
    await act(async () => {
      descriptor.set!.call(revealed, "2");
      revealed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(revealed.isConnected).toBe(true);
    expect(revealed.getAttribute("aria-invalid")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports a desktop file action failure without an extra live region", async () => {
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
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn().mockRejectedValue(new Error("Cannot open logs."))}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    await act(async () => button("Open logs").click());
    expect(document.body.textContent).toContain("Cannot open logs.");
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Cannot open logs.", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a feedback field's error visible after saving reading settings", async () => {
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
            accessibility: vi.fn().mockResolvedValue(undefined),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    const feedback = document.querySelector<HTMLInputElement>("#periodic-interval")!;
    const reading = document.querySelector<HTMLInputElement>("#preview-words")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(feedback, "0");
      feedback.dispatchEvent(new Event("input", { bubbles: true }));
      descriptor.set!.call(reading, "80");
      reading.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => button("Save all").click());
    expect(feedback.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("#periodic-interval-error")?.textContent).toContain(
      "positive number",
    );
    await act(async () => button("Save reading and navigation").click());
    expect(feedback.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("#periodic-interval-error")?.textContent).toContain(
      "positive number",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("marks and focuses the storage folders field when a folder is rejected", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const message = "Folder 1 in the list must be an absolute path.";
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={{
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn().mockRejectedValue(new HttpError(message, 400, "invalid-request")),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    const input = document.querySelector<HTMLTextAreaElement>("#session-roots")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!;
    const type = async (value: string) =>
      act(async () => {
        descriptor.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("relative");
    await act(async () => button("Save session storage").click());
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain("session-roots-error");
    expect(document.querySelector("#session-roots-error")?.textContent).toBe(message);
    expect(document.activeElement).toBe(input);
    await type("relative-2");
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(document.querySelector("#session-roots-error")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("focuses an invalid field in the section being saved, not an earlier invalid section", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={{
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button("Settings").click());
    const reading = document.querySelector<HTMLInputElement>("#preview-words")!;
    const feedback = document.querySelector<HTMLInputElement>("#periodic-interval")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(reading, "0");
      reading.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save reading and navigation").click());
    expect(document.activeElement).toBe(reading);
    await act(async () => {
      descriptor.set!.call(feedback, "0");
      feedback.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save speech and sound").click());
    expect(document.activeElement).toBe(feedback);
    expect(reading.getAttribute("aria-invalid")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
