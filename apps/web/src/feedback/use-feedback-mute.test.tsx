// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useDesktopMute, useFeedbackMute, type ProgressMuteSnapshot } from "./use-feedback-mute";
import { useFeedbackMuteShortcuts } from "./use-feedback-mute-shortcuts";
import { announceForeground } from "./foreground-announcement";
import { useDesktopFeedback } from "./use-desktop-feedback";
import { setRemoteMode } from "../platform/http";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("./foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("./feedback-connection", () => ({
  connectFeedback: vi.fn(
    (_report: (message: string) => void, onConnection: (id: string | null) => void) => {
      onConnection("1");
      return () => onConnection(null);
    },
  ),
}));
const currentProgress = (): ProgressMuteSnapshot => ({ muted: false, revision: 0 });
const synchronizeProgress = () => {};

it("keeps independent runtime overrides and reconciles saved preferences", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let mute!: ReturnType<typeof useFeedbackMute>;
  function Example({ saved }: { saved?: { soundMuted?: boolean; progressSpeechMuted?: boolean } }) {
    mute = useFeedbackMute(saved, true);
    return null;
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => mute.toggleSounds());
    await act(async () => mute.toggleProgressSpeech());
    expect(mute).toMatchObject({
      soundMuted: true,
      progressSpeechMuted: true,
      soundSource: "runtime",
      progressSpeechSource: "runtime",
    });
    await act(async () => {
      mute.reconcile(undefined, { soundMuted: true });
      root.render(<Example saved={{ soundMuted: true }} />);
    });
    expect(mute).toMatchObject({
      soundMuted: true,
      progressSpeechMuted: true,
      soundSource: "persisted",
      progressSpeechSource: "runtime",
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("serializes desktop mute updates so older requests cannot overwrite newer choices", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const pending: Array<() => void> = [];
  const invoke = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        pending.push(resolve);
      }),
  );
  Object.defineProperty(window, "__TAURI__", {
    configurable: true,
    value: { core: { invoke } },
  });

  const report = vi.fn();
  function Example({ muted }: { muted: boolean }) {
    useDesktopMute("1", true, muted, false, report, currentProgress, synchronizeProgress);
    return null;
  }
  try {
    await act(async () => root.render(<Example muted={false} />));
    await act(async () => root.render(<Example muted />));
    expect(invoke).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.splice(0).forEach((resolve) => resolve());
    });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(4));
    expect(invoke).toHaveBeenNthCalledWith(3, "plugin:desktop|feedback_sound_muted", {
      connection: "1",
      muted: true,
    });
    await act(async () => {
      pending.splice(0).forEach((resolve) => resolve());
    });
    expect(report).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window, "__TAURI__");
    host.remove();
  }
});

it("synchronizes Local native mute while connected to a Remote backend", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const invoke = vi.fn(async () => {});
  const report = vi.fn();
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  let mute!: ReturnType<typeof useFeedbackMute>;
  function Example() {
    const selected = useRef<string>(undefined);
    mute = useFeedbackMute(undefined, true);
    const feedback = useDesktopFeedback("available", selected, mute.currentProgress);
    useDesktopMute(
      feedback.connection,
      true,
      mute.soundMuted,
      mute.progressSpeechMuted,
      report,
      mute.currentProgress,
      mute.synchronizeProgress,
    );
    return null;
  }
  try {
    setRemoteMode(true);
    await act(async () => root.render(<Example />));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    await act(async () => mute.toggleSounds());
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_sound_muted", {
        connection: "1",
        muted: true,
      }),
    );
    expect(report).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    setRemoteMode(false);
    Reflect.deleteProperty(window, "__TAURI__");
    host.remove();
  }
});

it("reports a failed native mute update until synchronization succeeds", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let fail = true;
  const invoke = vi.fn(async (command: string) => {
    if (fail && command.endsWith("feedback_sound_muted")) throw new Error("unavailable");
  });
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  const report = vi.fn();
  let error = "";
  function Example({ muted }: { muted: boolean }) {
    error = useDesktopMute("1", true, muted, false, report, currentProgress, synchronizeProgress);
    return null;
  }
  try {
    await act(async () => root.render(<Example muted />));
    expect(error).toContain("Mute controls show requested settings");
    expect(report).toHaveBeenCalledWith("Cannot update sound mute: unavailable");
    fail = false;
    await act(async () => root.render(<Example muted={false} />));
    expect(error).toBe("");
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window, "__TAURI__");
    host.remove();
  }
});

it("clears a prior synchronization error when the same connection rebinds", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const pending: Array<() => void> = [];
  let fail = true;
  const invoke = vi.fn((command: string) => {
    if (fail && command.endsWith("feedback_sound_muted")) return Promise.reject("unavailable");
    if (fail) return Promise.resolve();
    return new Promise<void>((resolve) => pending.push(resolve));
  });
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  const report = vi.fn();
  let error = "";
  function Example({ loaded }: { loaded: boolean }) {
    error = useDesktopMute("1", loaded, false, false, report, currentProgress, synchronizeProgress);
    return null;
  }
  try {
    await act(async () => root.render(<Example loaded />));
    expect(error).toContain("Mute controls show requested settings");
    fail = false;
    await act(async () => root.render(<Example loaded={false} />));
    expect(error).toContain("Mute controls show requested settings");
    await act(async () => root.render(<Example loaded />));
    expect(error).toBe("");
    expect(pending).toHaveLength(2);
    await act(async () => pending.splice(0).forEach((resolve) => resolve()));
    expect(error).toBe("");
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window, "__TAURI__");
    host.remove();
  }
});

it("reports when desktop mute is unavailable", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const report = vi.fn();
  let error = "";
  function Example() {
    error = useDesktopMute("1", true, false, false, report, currentProgress, synchronizeProgress);
    return null;
  }
  try {
    await act(async () => root.render(<Example />));
    expect(error).toBe("Cannot update desktop feedback mute: desktop is unavailable.");
    expect(report).toHaveBeenCalledWith(error);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("only synchronizes the progress revision applied to the current connection", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const pending: Array<() => void> = [];
  const invoke = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        pending.push(resolve);
      }),
  );
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  const report = vi.fn();
  let mute!: ReturnType<typeof useFeedbackMute>;
  function Example() {
    mute = useFeedbackMute(undefined, true);
    useDesktopMute(
      "1",
      true,
      mute.soundMuted,
      mute.progressSpeechMuted,
      report,
      mute.currentProgress,
      mute.synchronizeProgress,
    );
    return null;
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => mute.toggleProgressSpeech());
    await act(async () => mute.toggleProgressSpeech());
    expect(mute.currentProgress()).toMatchObject({ muted: false, revision: 2 });
    await act(async () => pending.splice(0).forEach((resolve) => resolve()));
    expect(mute.currentProgress().synchronizedConnection).toBeUndefined();
    await act(async () => pending.splice(0).forEach((resolve) => resolve()));
    expect(mute.currentProgress().synchronizedConnection).toBeUndefined();
    await act(async () => pending.splice(0).forEach((resolve) => resolve()));
    expect(mute.currentProgress().synchronizedConnection).toBe("1");
    expect(report).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(window, "__TAURI__");
    host.remove();
  }
});

it("toggles independent mute shortcuts without treating AltGraph as a shortcut", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let mute!: ReturnType<typeof useFeedbackMute>;
  function Example() {
    mute = useFeedbackMute(undefined, true);
    useFeedbackMuteShortcuts(mute);
    return null;
  }
  const press = (options: KeyboardEventInit, altGraph = false) => {
    const event = new KeyboardEvent("keydown", {
      key: "m",
      code: "KeyM",
      bubbles: true,
      cancelable: true,
      ...options,
    });

    if (altGraph) Object.defineProperty(event, "getModifierState", { value: () => true });
    window.dispatchEvent(event);
  };
  try {
    await act(async () => root.render(<Example />));
    await act(async () => press({ altKey: true, shiftKey: true }));
    expect(mute.soundMuted).toBe(true);
    expect(mute.progressSpeechMuted).toBe(false);
    await act(async () => press({ altKey: true, ctrlKey: true }, true));
    expect(mute.progressSpeechMuted).toBe(false);
    await act(async () => press({ altKey: true, ctrlKey: true }));
    expect(mute.progressSpeechMuted).toBe(true);
    expect(announceForeground).toHaveBeenCalledWith("Progress speech muted.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  }
});

it("announces a desktop mute request without claiming disconnected native feedback changed", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function Example() {
    const mute = useFeedbackMute(undefined, true);
    useFeedbackMuteShortcuts(mute, false);
    return null;
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "m",
          code: "KeyM",
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(announceForeground).toHaveBeenCalledWith(
      "Sound mute requested. Reconnect desktop feedback to apply it locally.",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  }
});

it("announces desktop mute requests while native synchronization is pending", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function Example() {
    const mute = useFeedbackMute(undefined, true);
    useFeedbackMuteShortcuts(mute, true);
    return null;
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "m",
          code: "KeyM",
          altKey: true,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(announceForeground).toHaveBeenCalledWith("Progress speech mute requested.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  }
});
