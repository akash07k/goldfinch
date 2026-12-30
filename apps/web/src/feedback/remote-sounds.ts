import type { ConversationFeedbackKind } from "contracts";
import { captureRequestOwner, requestJson } from "../platform/http";

type Cue = ConversationFeedbackKind | "generation";

// The native Rust player generates these built-ins, but browsers and standalone
// backends cannot use that Windows-only player. Keep this fallback in sync with
// sound_worker.rs; removing it breaks built-in and missing-theme-cue playback.
const frequencies: Record<Exclude<Cue, "generation">, number> = {
  submission: 440,
  thinking: 523.25,
  "tool-start": 587.33,
  "tool-finish": 659.25,
  "tool-interrupted": 466.16,
  queue: 698.46,
  completion: 783.99,
  stopped: 392,
  error: 329.63,
  input: 880,
};

function builtin(context: AudioContext, cue: Cue) {
  const rate = 22_050;
  const count = cue === "generation" ? 1_323 : 2_646;
  const buffer = context.createBuffer(1, count, rate);
  const samples = buffer.getChannelData(0);
  let noise = 0x1234_5678;
  for (let index = 0; index < count; index++) {
    const edge = Math.min(index, count - 1 - index);
    const envelope = Math.min(edge / 180, 1);
    let sample: number;
    if (cue === "generation") {
      noise = (Math.imul(noise, 1_664_525) + 1_013_904_223) >>> 0;
      const signed = ((noise >>> 16) << 16) >> 16;
      sample = (signed / 32_767) * (1 - index / count) ** 3;
    } else {
      sample = Math.sin((2 * Math.PI * frequencies[cue] * index) / rate);
    }
    samples[index] = (sample * envelope * (cue === "generation" ? 3_500 : 7_000)) / 32_768;
  }
  return buffer;
}

/** `repeated` lets automatic cues report a blocked browser once instead of on every cue. */
export class SoundBlockedError extends Error {
  readonly repeated: boolean;

  constructor(repeated: boolean) {
    super("Sound playback is blocked. Select Enable sounds.");
    this.repeated = repeated;
  }
}

export function createRemoteSoundPlayer(report: (message: string) => void, blocked: () => void) {
  let context: AudioContext | undefined;
  let revision = 0;
  let refused = false;
  const active = new Map<() => void, Cue>();
  const cache = new Map<string, { owner: () => boolean; buffer: Promise<AudioBuffer> }>();
  const audio = () => (context ??= new AudioContext());

  function load(ctx: AudioContext, theme: string, cue: Cue) {
    const key = JSON.stringify([theme, cue]);
    const existing = cache.get(key);
    if (existing?.owner()) return existing.buffer;
    const owner = captureRequestOwner();
    const current = revision;
    const buffer = (async () => {
      const query = new URLSearchParams({ theme, cue });
      const result: unknown = await requestJson(
        `/api/settings/sound?${query.toString()}`,
        "Cannot load sound",
      );
      if (
        typeof result !== "object" ||
        result === null ||
        !("data" in result) ||
        (result.data !== null && typeof result.data !== "string") ||
        ("warning" in result && typeof result.warning !== "string")
      )
        throw new Error("The backend returned an invalid sound.");
      if (!owner() || current !== revision) return builtin(ctx, cue);
      if ("warning" in result && typeof result.warning === "string") report(result.warning);
      if (result.data === null) return builtin(ctx, cue);
      const bytes = Uint8Array.from(atob(result.data), (character) => character.charCodeAt(0));
      return ctx.decodeAudioData(bytes.buffer);
    })();
    cache.set(key, { owner, buffer });
    void buffer.catch(() => {
      if (cache.get(key)?.buffer === buffer) cache.delete(key);
    });
    return buffer;
  }

  function requireRunning(ctx: AudioContext) {
    if (ctx.state === "running") {
      refused = false;
      return;
    }
    blocked();
    const error = new SoundBlockedError(refused);
    refused = true;
    throw error;
  }

  return {
    async enable() {
      const ctx = audio();
      await ctx.resume();
      if (ctx.state !== "running") throw new Error("Audio is still blocked by the browser.");
    },
    async play(cue: Cue, theme: string, signal?: AbortSignal, onStarted?: () => void) {
      if (signal?.aborted) return;
      const owner = captureRequestOwner();
      const current = revision;
      const ctx = audio();
      requireRunning(ctx);
      let buffer: AudioBuffer;
      try {
        buffer = await load(ctx, theme, cue);
      } catch (error) {
        if (current !== revision || !owner() || signal?.aborted) return;
        throw error;
      }
      if (current !== revision || !owner() || signal?.aborted) return;
      requireRunning(ctx);
      await new Promise<void>((resolve, reject) => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          active.delete(stop);
          signal?.removeEventListener("abort", stop);
          source.onended = null;
          source.disconnect();
          resolve();
        };
        const stop = () => {
          try {
            source.stop();
          } catch (error) {
            report(`Cannot stop sound: ${error instanceof Error ? error.message : String(error)}`);
          }
          finish();
        };
        active.set(stop, cue);
        source.onended = finish;
        signal?.addEventListener("abort", stop, { once: true });
        try {
          source.start();
          onStarted?.();
        } catch (error) {
          signal?.removeEventListener("abort", stop);
          active.delete(stop);
          source.disconnect();
          reject(error);
        }
      });
    },
    stopForMute() {
      revision++;
      for (const [stop, cue] of active) if (cue === "generation") stop();
      cache.clear();
    },
    close() {
      revision++;
      for (const stop of active.keys()) stop();
      cache.clear();
      if (context && context.state !== "closed")
        void context.close().catch((error: unknown) => {
          console.error("Cannot close remote sound playback:", error);
        });
      context = undefined;
    },
  };
}

export type RemoteSoundPlayer = ReturnType<typeof createRemoteSoundPlayer>;
