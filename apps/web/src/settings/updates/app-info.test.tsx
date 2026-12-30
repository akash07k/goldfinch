// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { defaultSettings } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { AppInfo } from "./app-info";
import { desktopAction, desktopRuntimeInfo } from "../../platform/platform";
import { writeClipboardText } from "../../platform/clipboard";

vi.mock("../../platform/platform", () => ({
  desktopAction: vi.fn(),
  desktopRuntimeInfo: vi.fn(),
  hasDesktop: () => true,
}));
vi.mock("../../platform/http", () => ({ isRemoteMode: () => false }));
vi.mock("../../platform/clipboard", () => ({ writeClipboardText: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mute = {
  loaded: true,
  soundMuted: false,
  soundSource: "persisted" as const,
  progressSpeechMuted: false,
  progressSpeechSource: "persisted" as const,
  toggleSounds: () => {},
  toggleProgressSpeech: () => {},
  reconcile: () => {},
};
const desktop = {
  appVersion: "0.1.0",
  build: "debug" as const,
  gitRevision: "abcdef",
  os: "windows",
  arch: "x86_64",
  bunVersion: "1.5.0",
  piVersion: "1.12.0",
  packageInfoError: false,
  localLogsAvailable: true,
};

async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === label && !item.closest("[hidden]"),
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => button.click());
}

it("opens from the menu control and copies the runtime report", async () => {
  vi.mocked(desktopRuntimeInfo).mockResolvedValue(desktop);
  vi.mocked(writeClipboardText).mockResolvedValue(true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const control = createRef<{ open: () => boolean }>();
  try {
    await act(async () =>
      root.render(
        <AppInfo
          state={{
            type: "foundation-state",
            appVersion: "0.1.0",
            settings: defaultSettings,
            runtime: { os: "win32", arch: "x64", bunVersion: "1.5.0" },
          }}
          connection="connected"
          desktopAvailable
          mute={mute}
          controlRef={control}
        />,
      ),
    );
    await act(async () => {
      expect(control.current?.open()).toBe(true);
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Bundled Pi: 1.12.0");
    await click("Copy diagnostics");
    expect(writeClipboardText).toHaveBeenCalledWith(
      expect.stringContaining("Git revision: abcdef"),
    );
    await click("Open logs");
    expect(desktopAction).toHaveBeenCalledWith("open-logs");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("opens with Alt+I and ignores AltGraph and repeat events", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const control = createRef<{ open: () => boolean }>();
  const press = async (repeat: boolean, altGraph: boolean) => {
    const event = new KeyboardEvent("keydown", {
      key: "i",
      altKey: true,
      repeat,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "getModifierState", { value: () => altGraph });
    await act(async () => window.dispatchEvent(event));
    return event.defaultPrevented;
  };
  try {
    await act(async () =>
      root.render(
        <AppInfo
          connection="connecting"
          desktopAvailable={false}
          mute={mute}
          controlRef={control}
        />,
      ),
    );
    expect(await press(true, false)).toBe(false);
    expect(await press(false, true)).toBe(false);
    expect(await press(false, false)).toBe(true);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("App Info");
    const logs = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Open logs",
    );
    expect(logs?.disabled || logs?.getAttribute("aria-disabled") === "true").toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps local logs available when bundled metadata cannot be read", async () => {
  vi.mocked(desktopRuntimeInfo).mockResolvedValueOnce({
    ...desktop,
    bunVersion: null,
    piVersion: null,
    packageInfoError: true,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const control = createRef<{ open: () => boolean }>();
  try {
    await act(async () =>
      root.render(
        <AppInfo connection="connected" desktopAvailable mute={mute} controlRef={control} />,
      ),
    );
    await act(async () => control.current?.open());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Bundled runtime metadata is unavailable",
    );
    await click("Open logs");
    expect(desktopAction).toHaveBeenCalledWith("open-logs");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("ignores identity replies for a closed dialog", async () => {
  let resolve!: (value: typeof desktop) => void;
  vi.mocked(desktopRuntimeInfo).mockImplementationOnce(
    () => new Promise((done) => (resolve = done)),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const control = createRef<{ open: () => boolean }>();
  try {
    await act(async () =>
      root.render(
        <AppInfo connection="connected" desktopAvailable mute={mute} controlRef={control} />,
      ),
    );
    await act(async () => control.current?.open());
    await click("Close");
    await act(async () => resolve(desktop));
    vi.mocked(desktopRuntimeInfo).mockRejectedValueOnce(new Error("not available"));
    await act(async () => control.current?.open());
    expect(document.body.textContent).toContain("Desktop runtime information is unavailable");
    expect(document.body.textContent).not.toContain("Git revision: abcdef");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
