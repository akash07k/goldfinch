// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createConversationAnnouncements, type ClassifiedConversationFeedback } from "contracts";
import { announceForeground, isForeground } from "./foreground-announcement";
import {
  deliverRemoteFeedback,
  useRemoteGenerationSound,
  useRemoteSounds,
} from "./use-remote-sounds";
import { RemoteSoundControl } from "./remote-sound-control";
import { SoundBlockedError, type RemoteSoundPlayer } from "./remote-sounds";
import { createSessionReferences } from "../sessions/session-references";

const environment = vi.hoisted(() => ({ remote: false, desktop: false, report: vi.fn() }));
vi.mock("../platform/http", () => ({
  captureRequestOwner: () => () => true,
  isRemoteMode: () => environment.remote,
  requestJson: vi.fn().mockResolvedValue({ data: null }),
}));
vi.mock("../platform/platform", () => ({ hasDesktop: () => environment.desktop }));
vi.mock("./use-deferred-error-toast", () => ({
  useDeferredErrorToast: () => ({ report: environment.report }),
}));
vi.mock("./foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: vi.fn(() => true),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const event: ClassifiedConversationFeedback = {
  kind: "completion",
  sessionId: "session",
  message: "Session finished.",
  foregroundMessage: "Finished.",
  completion: true,
  speech: true,
  sound: true,
  soundOrder: "sound-first",
  soundTheme: "finch",
};

function player() {
  return {
    play: vi.fn<RemoteSoundPlayer["play"]>().mockResolvedValue(undefined),
    enable: vi.fn<RemoteSoundPlayer["enable"]>(),
    stopForMute: vi.fn<RemoteSoundPlayer["stopForMute"]>(),
    close: vi.fn<RemoteSoundPlayer["close"]>(),
  };
}

afterEach(() => {
  environment.remote = false;
  environment.desktop = false;
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("honors event sound preferences and sound-first or simultaneous speech", async () => {
  const audio = player();
  let end!: () => void;
  vi.mocked(audio.play).mockImplementationOnce(
    () => new Promise<void>((resolve) => (end = resolve)),
  );
  const report = vi.fn();
  deliverRemoteFeedback(event, audio, report);
  expect(audio.play).toHaveBeenCalledWith("completion", "finch");
  expect(announceForeground).not.toHaveBeenCalled();
  end();
  await Promise.resolve();
  expect(announceForeground).toHaveBeenCalledWith("Finished.");
  vi.mocked(announceForeground).mockClear();
  deliverRemoteFeedback({ ...event, soundOrder: "simultaneous" }, audio, report);
  expect(announceForeground).toHaveBeenCalledWith("Finished.");
  vi.mocked(audio.play).mockClear();
  vi.mocked(announceForeground).mockClear();
  deliverRemoteFeedback({ ...event, sound: false, speech: false }, audio, report);
  expect(audio.play).not.toHaveBeenCalled();
  expect(announceForeground).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

it("does not deliver delayed progress speech after mute was toggled", async () => {
  const audio = player();
  let end!: () => void;
  let progress = { muted: false, epoch: 0 };
  vi.mocked(audio.play).mockImplementationOnce(
    () => new Promise<void>((resolve) => (end = resolve)),
  );
  deliverRemoteFeedback(
    { ...event, kind: "thinking" },
    audio,
    vi.fn(),
    undefined,
    undefined,
    () => progress,
  );
  progress = { muted: true, epoch: 1 };
  progress = { muted: false, epoch: 1 };
  end();
  await Promise.resolve();
  expect(announceForeground).not.toHaveBeenCalled();
});

it("reports sound failures without losing the speech announcement", async () => {
  const audio = player();
  vi.mocked(audio.play).mockRejectedValue(new Error("device unavailable"));
  const report = vi.fn();
  deliverRemoteFeedback(event, audio, report);
  await Promise.resolve();
  expect(report).toHaveBeenCalledWith("Cannot play sound: device unavailable");
  expect(announceForeground).toHaveBeenCalledWith("Finished.");
});

it("keeps speaking without reporting a browser block it already reported", async () => {
  const audio = player();
  vi.mocked(audio.play).mockRejectedValue(new SoundBlockedError(true));
  const report = vi.fn();
  deliverRemoteFeedback(event, audio, report);
  await Promise.resolve();
  expect(report).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith("Finished.");
});

it("chooses session wording when delayed speech is delivered, in both switch directions", async () => {
  const audio = player();
  let end!: () => void;
  let selected = "session";
  vi.mocked(audio.play).mockImplementation(() => new Promise<void>((resolve) => (end = resolve)));
  const feedback = {
    ...event,
    message: "Session Project: Response finished.",
    foregroundMessage: "Response finished.",
  };
  deliverRemoteFeedback(feedback, audio, vi.fn(), () => selected);
  selected = "other";
  end();
  await Promise.resolve();
  expect(announceForeground).toHaveBeenLastCalledWith("Session Project: Response finished.");
  selected = "other";
  deliverRemoteFeedback(feedback, audio, vi.fn(), () => selected);
  selected = "session";
  end();
  await Promise.resolve();
  expect(announceForeground).toHaveBeenLastCalledWith("Response finished.");
});

it("uses the current session name when sound-first speech is delivered", async () => {
  const audio = player();
  let end!: () => void;
  let name = "Original";
  vi.mocked(audio.play).mockImplementationOnce(
    () => new Promise<void>((resolve) => (end = resolve)),
  );
  deliverRemoteFeedback(
    { ...event, message: "Session Original: Tool read failed.", foregroundMessage: undefined },
    audio,
    vi.fn(),
    () => "other",
    { original: "Original", current: () => name },
  );
  name = "Renamed";
  end();
  await Promise.resolve();
  expect(announceForeground).toHaveBeenLastCalledWith("Session Renamed: Tool read failed.");
});

it("resolves classified remote feedback through the session reference at delivery", async () => {
  let end!: () => void;
  class AudioFixture {
    state = "running";
    destination = {};
    async close() {}
    createBuffer(_channels: number, count: number) {
      return { getChannelData: () => new Float32Array(count) };
    }
    createBufferSource() {
      const source = {
        buffer: null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {
          end = () => source.onended?.();
        },
      };
      return source;
    }
  }
  vi.stubGlobal("AudioContext", AudioFixture);
  const references = createSessionReferences();
  const source = {
    sessionId: "session",
    name: "Original: project",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const selected = { ...source, sessionId: "other", name: "Other" };
  const initial = {
    type: "conversation-state" as const,
    session: selected,
    background: [{ ...source, waiting: false }],
  };
  references.setConversation(initial);
  const selectedRef = { current: "other" as string | undefined };
  let feedback!: ReturnType<typeof useRemoteSounds>["feedback"];
  function Example() {
    feedback = useRemoteSounds(selectedRef, references).feedback;
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const announcements = createConversationAnnouncements(() => {}, { onFeedback: feedback });
    announcements.setFeedback({
      events: { error: { speech: true, sound: true } },
      soundOrder: "sound-first",
    });
    announcements.receive(initial);
    const tool = { type: "tool_execution_end", toolName: "read", isError: true };
    await act(async () => {
      announcements.receive({
        type: "conversation-event",
        sessionId: "session",
        event: tool,
      });
      await vi.waitFor(() => expect(end).toBeTypeOf("function"));
    });
    references.setConversation({
      ...initial,
      background: [{ ...source, name: "Renamed: project", waiting: false }],
    });
    await act(async () => end());
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Session Renamed: project: Tool read ended with an error or was interrupted.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps Local native feedback separate and enables remote desktop playback", async () => {
  const played = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  class AudioFixture {
    state = "suspended";
    destination = {};
    async resume() {
      this.state = "running";
    }
    async close() {
      this.state = "closed";
    }
    createBuffer(_channels: number, count: number) {
      const samples = new Float32Array(count);
      return { getChannelData: () => samples };
    }
    createBufferSource() {
      const source = {
        buffer: null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {
          played();
          queueMicrotask(() => source.onended?.());
        },
      };
      return source;
    }
  }
  vi.stubGlobal("AudioContext", AudioFixture);
  environment.desktop = true;
  let feedback!: (value: ClassifiedConversationFeedback) => void;
  function Example() {
    const sounds = useRemoteSounds();
    feedback = sounds.feedback;
    return <RemoteSoundControl blocked={sounds.blocked} enable={sounds.enable} />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    await act(async () => feedback(event));
    expect(container.querySelector("button")).toBeNull();
    expect(announceForeground).not.toHaveBeenCalled();
    environment.remote = true;
    await act(async () => feedback(event));
    const enable = container.querySelector("button");
    expect(enable?.textContent).toBe("Enable sounds");
    expect(announceForeground).toHaveBeenCalledWith("Finished.");
    await act(async () => enable!.click());
    await act(async () => feedback(event));
    expect(played).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
  }
});

it("lets an active alert finish on mute and suppresses later sounds", async () => {
  const started = vi.fn();
  const stopped = vi.fn();
  let end!: () => void;
  class AudioFixture {
    state = "running";
    destination = {};
    async close() {}
    createBuffer(_channels: number, count: number) {
      return { getChannelData: () => new Float32Array(count) };
    }
    createBufferSource() {
      const source = {
        buffer: null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        stop: stopped,
        start() {
          started();
          end = () => source.onended?.();
        },
      };
      return source;
    }
  }
  vi.stubGlobal("AudioContext", AudioFixture);
  let feedback!: ReturnType<typeof useRemoteSounds>["feedback"];
  function Example({ muted }: { muted: boolean }) {
    feedback = useRemoteSounds(undefined, undefined, muted).feedback;
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example muted={false} />));
    await act(async () => {
      feedback(event);
      await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    });
    await act(async () => root.render(<Example muted />));
    expect(stopped).not.toHaveBeenCalled();
    expect(announceForeground).not.toHaveBeenCalled();
    await act(async () => end());
    expect(announceForeground).toHaveBeenCalledWith("Finished.");
    await act(async () => feedback(event));
    expect(started).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps keyboard focus meaningful when sound playback is enabled", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let release!: () => void;
  let focusSaysIt = false;
  function Example() {
    const [blocked, setBlocked] = useState(true);
    async function enable(onEnabled: () => boolean) {
      await new Promise<void>((resolve) => (release = resolve));
      focusSaysIt = onEnabled();
      setBlocked(false);
    }
    return (
      <>
        <RemoteSoundControl blocked={blocked} enable={enable} />
        <button type="button">Other</button>
      </>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const enable = container.querySelector("button")!;
    enable.focus();
    await act(async () => enable.click());
    await act(async () => release());
    expect(document.activeElement?.textContent).toBe("Sounds enabled.");
    expect(focusSaysIt).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
  }
});

it("starts the default generation sound two seconds apart including playback", async () => {
  vi.useFakeTimers();
  const audio = player();
  const starts: number[] = [];
  vi.mocked(audio.play).mockImplementation(async (_cue, _theme, _signal, onStarted) => {
    if (starts.length === 0) await new Promise<void>((resolve) => setTimeout(resolve, 200));
    onStarted?.();
    starts.push(performance.now());
    await new Promise<void>((resolve) => setTimeout(resolve, 480));
  });
  function Example() {
    useRemoteGenerationSound(audio, true, "finch", undefined, 0, vi.fn());
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    await act(async () => vi.advanceTimersByTimeAsync(4_201));
    expect(starts).toEqual([200, 2_200, 4_200]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  [0, 481],
  [300, 780],
])("waits %i ms after the sound ends when explicitly configured", async (pause, interval) => {
  vi.useFakeTimers();
  const audio = player();
  const starts: number[] = [];
  vi.mocked(audio.play).mockImplementation(async (_cue, _theme, _signal, onStarted) => {
    onStarted?.();
    starts.push(performance.now());
    await new Promise<void>((resolve) => setTimeout(resolve, 480));
  });
  const report = vi.fn();
  function Example() {
    useRemoteGenerationSound(audio, true, "custom", pause, 0, report);
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    await act(async () => vi.advanceTimersByTimeAsync(interval * 2 + 1));
    expect(starts).toEqual([0, interval, interval * 2]);
    expect(audio.play).toHaveBeenCalledWith(
      "generation",
      "custom",
      expect.any(AbortSignal),
      expect.any(Function),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("plays generation only in the foreground and stops it on blur and disable", async () => {
  vi.useFakeTimers();
  const audio = player();
  const signals: AbortSignal[] = [];
  vi.mocked(audio.play).mockImplementation((_cue, _theme, signal) => {
    if (signal) signals.push(signal);
    return Promise.resolve();
  });
  const report = vi.fn();
  function Example({ enabled }: { enabled: boolean }) {
    useRemoteGenerationSound(audio, enabled, "finch", 300, 0, report);
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example enabled />));
    expect(audio.play).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(299));
    expect(audio.play).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(audio.play).toHaveBeenCalledTimes(2);
    await act(async () => window.dispatchEvent(new Event("blur")));
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(audio.play).toHaveBeenCalledTimes(2);
    vi.mocked(isForeground).mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(audio.play).toHaveBeenCalledTimes(2);
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(audio.play).toHaveBeenCalledTimes(3);
    await act(async () => root.render(<Example enabled={false} />));
    expect(signals.at(-1)?.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(audio.play).toHaveBeenCalledTimes(3);
    expect(report).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
