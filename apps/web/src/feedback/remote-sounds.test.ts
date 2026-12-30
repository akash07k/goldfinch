import { afterEach, expect, it, vi } from "vite-plus/test";
import { createRemoteSoundPlayer } from "./remote-sounds";

const http = vi.hoisted(() => ({
  request: vi.fn(),
  version: 0,
}));

vi.mock("../platform/http", () => ({
  requestJson: http.request,
  captureRequestOwner: () => {
    const version = http.version;
    return () => version === http.version;
  },
}));

class FakeAudioContext {
  static initialState = "running";
  static current: FakeAudioContext;
  state = FakeAudioContext.initialState;
  destination = {};
  started: unknown[] = [];
  endsAutomatically = true;
  decodeAudioData = vi.fn(async (bytes: ArrayBuffer) => ({ bytes }));
  source: ReturnType<FakeAudioContext["createBufferSource"]> | undefined;

  constructor() {
    FakeAudioContext.current = this;
  }

  createBuffer(_channels: number, count: number, rate: number) {
    const samples = new Float32Array(count);
    return { count, rate, samples, getChannelData: () => samples };
  }

  createBufferSource() {
    const source = {
      buffer: undefined as unknown,
      onended: null as (() => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: () => {
        this.started.push(source.buffer);
        if (this.endsAutomatically) queueMicrotask(() => source.onended?.());
      },
      stop: vi.fn(() => source.onended?.()),
    };
    this.source = source;
    return source;
  }

  async resume() {
    this.state = "running";
  }

  async close() {
    this.state = "closed";
  }
}

afterEach(() => {
  http.request.mockReset();
  http.version++;
  FakeAudioContext.initialState = "running";
  vi.unstubAllGlobals();
});

it("plays selected theme data and caches it for the current backend", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  http.request.mockResolvedValue({ data: btoa("wave") });
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  await player.play("completion", "finch");
  await player.play("completion", "finch");
  const context = FakeAudioContext.current;
  expect(http.request).toHaveBeenCalledOnce();
  expect(http.request.mock.calls[0]?.[0]).toContain("theme=finch&cue=completion");
  expect(context.decodeAudioData).toHaveBeenCalledOnce();
  expect(context.started).toHaveLength(2);
  http.version++;
  await player.play("completion", "finch");
  expect(http.request).toHaveBeenCalledTimes(2);
  player.close();
});

it("uses the built-in cue only for a missing theme or cue and reports missing themes", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const report = vi.fn();
  http.request.mockResolvedValue({ data: null, warning: "Theme missing." });
  const player = createRemoteSoundPlayer(report, vi.fn());
  await player.play("completion", "missing");
  const buffer = FakeAudioContext.current.started[0] as {
    count: number;
    samples: Float32Array;
  };
  expect(buffer.count).toBe(2646);
  expect(buffer.samples.some((sample) => sample !== 0)).toBe(true);
  expect(report).toHaveBeenCalledWith("Theme missing.");
  expect(FakeAudioContext.current.decodeAudioData).not.toHaveBeenCalled();
  player.close();
});

it("halves every built-in generation sample", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  http.request.mockResolvedValue({ data: null });
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  await player.play("generation", "");
  const { samples } = FakeAudioContext.current.started[0] as { samples: Float32Array };
  let noise = 0x1234_5678;
  for (let index = 0; index < samples.length; index++) {
    noise = (Math.imul(noise, 1_664_525) + 1_013_904_223) >>> 0;
    const signed = ((noise >>> 16) << 16) >> 16;
    const envelope = Math.min(Math.min(index, samples.length - 1 - index) / 180, 1);
    const original = (signed / 32_767) * (1 - index / samples.length) ** 3 * envelope * 7_000;
    expect(Math.abs(samples[index]! * 32_768 * 2 - original)).toBeLessThanOrEqual(1);
  }
  player.close();
});

it("offers recovery for blocked audio and plays after an explicit enable", async () => {
  FakeAudioContext.initialState = "suspended";
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const blocked = vi.fn();
  http.request.mockResolvedValue({ data: null });
  const player = createRemoteSoundPlayer(vi.fn(), blocked);
  await expect(player.play("input", "")).rejects.toMatchObject({
    message: "Sound playback is blocked. Select Enable sounds.",
    repeated: false,
  });
  await expect(player.play("completion", "")).rejects.toMatchObject({ repeated: true });
  expect(blocked).toHaveBeenCalled();
  expect(http.request).not.toHaveBeenCalled();
  await player.enable();
  await player.play("input", "");
  expect(FakeAudioContext.current.started).toHaveLength(1);
  FakeAudioContext.current.state = "suspended";
  await expect(player.play("input", "")).rejects.toMatchObject({ repeated: false });
  player.close();
});

it("does not play a sound after cancellation or backend switching during loading", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  let release!: (value: unknown) => void;
  http.request.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  const controller = new AbortController();
  const loading = player.play("generation", "finch", controller.signal);
  controller.abort();
  release({ data: null });
  await loading;
  expect(FakeAudioContext.current.started).toHaveLength(0);
  http.version++;
  const stale = player.play("input", "finch");
  http.version++;
  release({ data: null });
  await stale;
  expect(FakeAudioContext.current.started).toHaveLength(0);
  player.close();
});

it("discards an in-flight sound when its frontend closes", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  let release!: (value: unknown) => void;
  http.request.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  const loading = player.play("input", "finch");
  player.close();
  release({ data: null });
  await loading;
  expect(FakeAudioContext.current.started).toHaveLength(0);
});

it("discards a pending sound when muted", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  let release!: (value: unknown) => void;
  http.request.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  const playing = player.play("input", "finch");
  player.stopForMute();
  release({ data: null });
  await playing;
  expect(FakeAudioContext.current.started).toHaveLength(0);
  player.close();
});

it("loads the selected theme again when playback resumes after mute", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  let release!: (value: unknown) => void;
  http.request
    .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
    .mockResolvedValueOnce({ data: btoa("wave") });
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  const stale = player.play("input", "finch");
  player.stopForMute();
  await player.play("input", "finch");
  release({ data: btoa("old") });
  await stale;
  expect(http.request).toHaveBeenCalledTimes(2);
  expect(FakeAudioContext.current.decodeAudioData).toHaveBeenCalledOnce();
  player.close();
});

it("stops an active generation cue and reports invalid or failed sounds", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  http.request.mockResolvedValue({ data: null });
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  await player.play("input", "");
  const context = FakeAudioContext.current;
  context.endsAutomatically = false;
  const controller = new AbortController();
  const playing = player.play("generation", "", controller.signal);
  await vi.waitFor(() => expect(context.started).toHaveLength(2));
  controller.abort();
  await playing;
  expect(context.source?.stop).toHaveBeenCalledOnce();
  http.request.mockResolvedValueOnce({ data: 17 });
  await expect(player.play("error", "")).rejects.toThrow("invalid sound");
  http.request.mockRejectedValueOnce(new Error("Cannot read sound"));
  await expect(player.play("error", "")).rejects.toThrow("Cannot read sound");
  player.close();
});

it("lets an active alert finish when muted", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  http.request.mockResolvedValue({ data: null });
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  await player.enable();
  FakeAudioContext.current.endsAutomatically = false;
  const playing = player.play("input", "");
  await vi.waitFor(() => expect(FakeAudioContext.current.started).toHaveLength(1));
  const context = FakeAudioContext.current;
  player.stopForMute();
  expect(context.source?.stop).not.toHaveBeenCalled();
  context.source?.onended?.();
  await playing;
  player.close();
});

it("stops an active generation cue when muted", async () => {
  vi.stubGlobal("AudioContext", FakeAudioContext);
  http.request.mockResolvedValue({ data: null });
  const player = createRemoteSoundPlayer(vi.fn(), vi.fn());
  await player.enable();
  const context = FakeAudioContext.current;
  context.endsAutomatically = false;
  const playing = player.play("generation", "");
  await vi.waitFor(() => expect(context.started).toHaveLength(1));
  player.stopForMute();
  await playing;
  expect(context.source?.stop).toHaveBeenCalledOnce();
  player.close();
});
