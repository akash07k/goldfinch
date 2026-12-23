// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { toastForeground } from "../../feedback/foreground-toast";
import { FeedbackFields } from "./feedback-fields";
import { feedbackDraft, type FeedbackDraft } from "./feedback-draft";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class AudioFixture {
  static current: AudioFixture;
  state = "suspended";
  destination = {};
  started: ReturnType<AudioFixture["createBufferSource"]>[] = [];

  constructor() {
    AudioFixture.current = this;
  }

  async resume() {
    this.state = "running";
  }

  createBuffer(_channels: number, count: number) {
    const samples = new Float32Array(count);
    return { getChannelData: () => samples };
  }

  async decodeAudioData(bytes: ArrayBuffer) {
    return { bytes };
  }

  createBufferSource() {
    const source = {
      buffer: undefined as unknown,
      onended: null as (() => void) | null,
      connect() {},
      disconnect() {},
      start: () => {
        this.started.push(source);
      },
      stop: vi.fn(() => source.onended?.()),
    };
    return source;
  }

  async close() {
    this.state = "closed";
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function button(container: HTMLElement, label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function renderFeedback(root: Root, value = feedbackDraft()) {
  await act(async () =>
    root.render(
      <FeedbackFields
        value={value}
        onChange={() => {}}
        errors={{}}
        themes={["finch"]}
        disabled={false}
        active
      />,
    ),
  );
}

it("previews all distinct cues with the unsaved theme without changing settings", async () => {
  vi.stubGlobal("AudioContext", AudioFixture);
  const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ data: null }));
  vi.stubGlobal("fetch", fetch);
  const changed = vi.fn();
  function Example() {
    const [value, setValue] = useState(feedbackDraft());
    return (
      <FeedbackFields
        value={value}
        onChange={(next: FeedbackDraft) => {
          changed(next);
          setValue(next);
        }}
        errors={{}}
        themes={["Ocean"]}
        disabled={false}
        active
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const cues = [
      ["message submission", "submission"],
      ["thinking", "thinking"],
      ["tool start", "tool-start"],
      ["tool finish", "tool-finish"],
      ["interrupted tool", "tool-interrupted"],
      ["queued message", "queue"],
      ["completion", "completion"],
      ["stopped", "stopped"],
      ["error", "error"],
      ["input request", "input"],
      ["generation", "generation"],
    ];
    for (const [name] of cues) expect(button(container, `Preview ${name} sound`)).toBeTruthy();
    const theme = container.querySelector<HTMLSelectElement>("#sound-theme")!;
    const enabled = container.querySelector<HTMLInputElement>("#feedback-thinking-sound")!;
    await act(async () => {
      theme.value = "Ocean";
      theme.dispatchEvent(new Event("change", { bubbles: true }));
      if (enabled.checked) enabled.click();
    });
    const changesBeforePreview = changed.mock.calls.length;
    for (const [index, [name, cue]] of cues.entries()) {
      await act(async () => button(container, `Preview ${name} sound`).click());
      expect(fetch.mock.calls[index]?.[0]).toBe(`/api/settings/sound?theme=Ocean&cue=${cue}`);
      expect(button(container, `Stop ${name} sound`)).toBeTruthy();
      expect(AudioFixture.current.started).toHaveLength(index + 1);
      await act(async () => AudioFixture.current.started[index]?.onended?.());
      expect(button(container, `Preview ${name} sound`)).toBeTruthy();
    }
    expect(fetch).toHaveBeenCalledTimes(cues.length);
    expect(changed).toHaveBeenCalledTimes(changesBeforePreview);
    expect(enabled.checked).toBe(false);
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("plays generation once and reports a missing theme while using built-in audio", async () => {
  vi.stubGlobal("AudioContext", AudioFixture);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ data: null, warning: "Theme missing." })),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderFeedback(root, feedbackDraft({ soundTheme: "Missing", typingSound: false }));
    await act(async () => button(container, "Preview generation sound").click());
    const audio = AudioFixture.current;
    expect(audio.started).toHaveLength(1);
    expect(toastForeground).toHaveBeenCalledWith("Theme missing.", "error");
    await act(async () => audio.started[0]?.onended?.());
    expect(button(container, "Preview generation sound")).toBeTruthy();
    expect(audio.started).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("stops, replaces, and closes previews without restarting a pending load", async () => {
  vi.stubGlobal("AudioContext", AudioFixture);
  let release!: (response: Response) => void;
  const fetch = vi
    .fn()
    .mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)))
    .mockImplementation(async () => Response.json({ data: null }));
  vi.stubGlobal("fetch", fetch);
  const value = feedbackDraft();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (active: boolean, disabled = false) => (
    <FeedbackFields
      value={value}
      onChange={() => {}}
      errors={{}}
      themes={["finch"]}
      disabled={disabled}
      active={active}
    />
  );
  try {
    await act(async () => root.render(render(true)));
    await act(async () => button(container, "Preview thinking sound").click());
    const stale = AudioFixture.current;
    await act(async () => button(container, "Preview generation sound").click());
    const audio = AudioFixture.current;
    expect(audio.started).toHaveLength(1);
    await act(async () => release(Response.json({ data: null })));
    expect(audio.started).toHaveLength(1);
    expect(stale.started).toHaveLength(0);
    expect(button(container, "Stop generation sound")).toBeTruthy();
    await act(async () => button(container, "Preview tool start sound").click());
    expect(audio.started[0]?.stop).toHaveBeenCalledOnce();
    const replacement = AudioFixture.current;
    expect(replacement.started).toHaveLength(1);
    await act(async () => root.render(render(true, true)));
    expect(unavailable(button(container, "Stop tool start sound"))).toBe(false);
    await act(async () => button(container, "Stop tool start sound").click());
    expect(replacement.started[0]?.stop).toHaveBeenCalledOnce();
    expect(button(container, "Preview generation sound")).toBeTruthy();
    await act(async () => root.render(render(true)));
    await act(async () => button(container, "Preview generation sound").click());
    const closing = AudioFixture.current;
    expect(closing.started).toHaveLength(1);
    await act(async () => root.render(render(false)));
    expect(closing.started[0]?.stop).toHaveBeenCalledOnce();
    expect(unavailable(button(container, "Preview generation sound"))).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not load or play a preview stopped while audio is being enabled", async () => {
  vi.stubGlobal("AudioContext", AudioFixture);
  let release!: () => void;
  const resume = vi
    .spyOn(AudioFixture.prototype, "resume")
    .mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderFeedback(root);
    await act(async () => button(container, "Preview thinking sound").click());
    await act(async () => button(container, "Stop thinking sound").click());
    await act(async () => release());
    expect(fetch).not.toHaveBeenCalled();
    expect(AudioFixture.current.started).toHaveLength(0);
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    resume.mockRestore();
    container.remove();
  }
});

it("reports sound loading errors and resets the preview button", async () => {
  vi.stubGlobal("AudioContext", AudioFixture);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: { message: "Cannot read sound." } }, { status: 500 })),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderFeedback(root);
    await act(async () => button(container, "Preview error sound").click());
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot preview sound: Cannot read sound.",
      "error",
    );
    expect(button(container, "Preview error sound")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports playback failures and makes the preview available again", async () => {
  vi.stubGlobal("AudioContext", AudioFixture);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ data: null })),
  );
  const create = vi.spyOn(AudioFixture.prototype, "createBufferSource").mockImplementation(() => ({
    buffer: undefined,
    onended: null,
    connect() {},
    disconnect() {},
    start() {
      throw new Error("Audio device failed.");
    },
    stop: vi.fn(),
  }));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await renderFeedback(root);
    await act(async () => button(container, "Preview error sound").click());
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot preview sound: Audio device failed.",
      "error",
    );
    expect(button(container, "Preview error sound")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    create.mockRestore();
    container.remove();
  }
});
