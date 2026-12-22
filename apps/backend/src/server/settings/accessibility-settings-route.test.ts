import { expect, it, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eventReader } from "../../test-support/streams";
import { testTempRoot } from "../../test-support/temp";
import { loadSoundThemes, saveAccessibility } from "../../../../web/src/settings/settings-api";
import { createRemoteSoundPlayer } from "../../../../web/src/feedback/remote-sounds";
import { setRemoteController, setRemoteMode } from "../../../../web/src/platform/http";
import { loadSettings } from "../../settings/settings";
import { accessibilitySettingsRoute } from "./accessibility-settings-route";
import { createFoundationHandler } from "../foundation";
import { createRemoteApi } from "../connection/remote-api";
import { Hono } from "hono";

it("saves accessibility settings, publishes changes, and preserves external edits", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-accessibility-settings-test-"));
  const store = await loadSettings(root);
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: store.settings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    (action) => store.save({ ...store.settings, [action.kind]: action.value }),
  );
  const post = (body: unknown) =>
    handler.app.request("http://127.0.0.1:1234/api/settings/accessibility", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const reader = (await handler.app.request("http://127.0.0.1:1234/api/events")).body!.getReader();
  try {
    const nextEvent = eventReader(reader);
    await nextEvent();
    await nextEvent();
    expect((await post({ kind: "reading", value: { transcriptLoadSize: 0 } })).status).toBe(400);
    expect((await post({ kind: "feedback", value: { unknown: true } })).status).toBe(400);
    expect(
      (await post({ kind: "feedback", value: { generationSoundPauseMs: 20_001 } })).status,
    ).toBe(400);
    expect(
      (await post({ kind: "feedback", value: { inputWarningSeconds: [10, 10] } })).status,
    ).toBe(400);
    expect(
      (await post({ kind: "reading", value: { transcriptLoadSize: 75, previewTime: "clock" } }))
        .status,
    ).toBe(200);
    const event = await nextEvent();
    expect(event).toContain('"transcriptLoadSize":75');
    expect(store.settings.reading).toEqual({ transcriptLoadSize: 75, previewTime: "clock" });
    expect(
      (
        await post({
          kind: "feedback",
          value: {
            periodicStatus: false,
            inputCountdown: false,
            inputWarningSeconds: [30, 5],
            events: {
              tools: { speech: true, sound: false },
              toolInterrupted: { speech: false, sound: true },
            },
          },
        })
      ).status,
    ).toBe(200);
    const feedbackEvent = await nextEvent();
    expect(feedbackEvent).toContain('"periodicStatus":false');
    expect((await loadSettings(root)).settings.feedback).toEqual({
      periodicStatus: false,
      inputCountdown: false,
      inputWarningSeconds: [30, 5],
      events: {
        tools: { speech: true, sound: false },
        toolInterrupted: { speech: false, sound: true },
      },
    });
    expect(store.settings.reading).toEqual({ transcriptLoadSize: 75, previewTime: "clock" });
    const path = join(root, "settings.toml");
    const external = `${await readFile(path, "utf8")}\n# External edit\n`;
    await writeFile(path, external);
    const conflict = await post({ kind: "reading", value: { transcriptLoadSize: 25 } });
    expect(conflict.status).toBe(500);
    expect(await conflict.text()).toContain("changed outside Goldfinch");
    expect(await readFile(path, "utf8")).toBe(external);
    expect(store.settings.reading).toEqual({ transcriptLoadSize: 75, previewTime: "clock" });
    expect(errors).toEqual([]);
  } finally {
    await reader.cancel();
    await handler.close();
    await rm(root, { recursive: true });
  }
});

it("discovers theme folders at startup and reports discovery errors", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-sound-themes-test-"));
  const store = await loadSettings(root);
  const errors: Error[] = [];
  const bundled = join(root, "bundled");
  const route = () =>
    accessibilitySettingsRoute(
      root,
      async () => store.settings,
      () => {},
      (error) => errors.push(error),
      bundled,
    );
  try {
    const empty = route();
    expect(await (await empty.request("/sound-themes")).json()).toEqual({ themes: [] });
    await mkdir(join(bundled, "finch"), { recursive: true });
    await mkdir(join(root, "sounds", "finch"), { recursive: true });
    await mkdir(join(root, "sounds", "Ocean"), { recursive: true });
    await writeFile(join(root, "sounds", "notes.txt"), "not a theme");
    const initial = route();
    expect(await (await initial.request("/sound-themes")).json()).toEqual({
      themes: ["Ocean", "finch"],
    });
    await mkdir(join(root, "sounds", "Forest"));
    expect(await (await initial.request("/sound-themes")).json()).toEqual({
      themes: ["Ocean", "finch"],
    });
    expect(await (await route().request("/sound-themes")).json()).toEqual({
      themes: ["Forest", "Ocean", "finch"],
    });

    const blockedRoot = join(root, "blocked");
    await mkdir(blockedRoot);
    await writeFile(join(blockedRoot, "sounds"), "not a directory");
    const blocked = accessibilitySettingsRoute(
      blockedRoot,
      async () => store.settings,
      () => {},
      (error) => errors.push(error),
    );
    expect((await blocked.request("/sound-themes")).status).toBe(500);
    const blockedBundled = accessibilitySettingsRoute(
      root,
      async () => store.settings,
      () => {},
      (error) => errors.push(error),
      join(blockedRoot, "sounds"),
    );
    expect((await blockedBundled.request("/sound-themes")).status).toBe(500);
    expect(errors).toHaveLength(2);
  } finally {
    await rm(root, { recursive: true });
  }
});

it("serves only known theme cues, respecting custom theme precedence and missing cues", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-sound-cues-test-"));
  const bundled = join(root, "bundled");
  const custom = join(root, "sounds", "finch");
  const store = await loadSettings(root);
  const errors: Error[] = [];
  try {
    await mkdir(join(bundled, "finch"), { recursive: true });
    await mkdir(custom, { recursive: true });
    await writeFile(join(bundled, "finch", "completion.wav"), "bundled");
    await writeFile(join(custom, "completion.wav"), "custom");
    await writeFile(join(custom, "tool-interrupted.wav"), "interrupted");
    const app = accessibilitySettingsRoute(
      root,
      async () => store.settings,
      () => {},
      (error) => errors.push(error),
      bundled,
    );
    const get = (theme: string, cue: string) =>
      app.request(`/sound?${new URLSearchParams({ theme, cue }).toString()}`);
    expect(await (await get("finch", "completion")).json()).toEqual({
      data: Buffer.from("custom").toString("base64"),
    });
    expect(await (await get("finch", "tool-interrupted")).json()).toEqual({
      data: Buffer.from("interrupted").toString("base64"),
    });
    expect(await (await get("finch", "input")).json()).toEqual({ data: null });
    expect(await (await get("", "input")).json()).toEqual({ data: null });
    expect(await (await get("missing", "input")).json()).toEqual({
      data: null,
      warning: "Sound theme 'missing' was not found; using built-in sounds.",
    });
    expect((await get("../finch", "completion")).status).toBe(400);
    expect((await get("finch", "../settings")).status).toBe(400);
    await mkdir(join(custom, "error.wav"));
    expect((await get("finch", "error")).status).toBe(500);
    expect(errors).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true });
  }
});

it("plays remote theme data across the controller and settings route", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-sound-boundary-test-"));
  const store = await loadSettings(root);
  await mkdir(join(root, "sounds", "Ocean"), { recursive: true });
  await writeFile(join(root, "sounds", "Ocean", "completion.wav"), Uint8Array.of(1, 2, 3));
  const decoded: number[][] = [];
  const played: unknown[] = [];
  const oldAudio = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  class AudioFixture {
    state = "running";
    destination = {};
    async decodeAudioData(bytes: ArrayBuffer) {
      decoded.push([...new Uint8Array(bytes)]);
      return { bytes };
    }
    createBuffer(_channels: number, count: number) {
      const samples = new Float32Array(count);
      return { getChannelData: () => samples };
    }
    createBufferSource() {
      const source = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {
          played.push(source.buffer);
          queueMicrotask(() => source.onended?.());
        },
      };
      return source;
    }
    async close() {
      this.state = "closed";
    }
  }
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: AudioFixture });
  const route = accessibilitySettingsRoute(
    root,
    async () => store.settings,
    () => {},
    (error) => {
      throw error;
    },
  );
  const backend = new Hono().route("/api/settings", route);
  const remote = createRemoteApi(backend);
  const fixtureFetch = Object.assign(
    async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      if (typeof input !== "string" || !input.startsWith("/api/settings/sound?"))
        throw new Error("Unexpected network request");
      return remote.request(`http://127.0.0.1:1234${input}`, init);
    },
    { preconnect: () => {} },
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
  const report: string[] = [];
  const player = createRemoteSoundPlayer(
    (message) => report.push(message),
    () => {},
  );
  try {
    const response = await remote.request("/api/controller", { method: "POST" });
    const { id } = (await response.json()) as { id: string };
    setRemoteMode(true);
    setRemoteController(id);
    await player.play("completion", "Ocean");
    await player.play("generation", "Ocean");
    expect(decoded).toEqual([[1, 2, 3]]);
    expect(played).toHaveLength(2);
    expect(report).toEqual([]);
  } finally {
    player.close();
    setRemoteMode(false);
    fetch.mockRestore();
    if (oldAudio) Object.defineProperty(globalThis, "AudioContext", oldAudio);
    else Reflect.deleteProperty(globalThis, "AudioContext");
    await rm(root, { recursive: true });
  }
});

it("connects the frontend client to real settings storage and preserves external edits", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-accessibility-client-test-"));
  const store = await loadSettings(root);
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  await mkdir(join(root, "sounds", "Ocean"), { recursive: true });
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: store.settings }),
    () => "http://127.0.0.1:1234",
    (error) => {
      throw error;
    },
    unused,
    root,
    unused,
    unused,
    unused,
    (action) => store.save({ ...store.settings, [action.kind]: action.value }),
  );
  const fixtureFetch = Object.assign(
    async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      if (typeof input !== "string" || !input.startsWith("/api/settings/"))
        throw new Error("Unexpected network request");
      return handler.app.request(`http://127.0.0.1:1234${input}`, init);
    },
    {
      preconnect: () => {
        throw new Error("Unexpected network preconnect");
      },
    },
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
  try {
    expect(await loadSoundThemes()).toEqual(["Ocean"]);
    const reading = {
      previewWordLimit: 80,
      previewTime: "relative" as const,
      previewClockWithRelative: true,
      previewClockExcludeRecent: true,
      previewClockRecentHours: 1.5,
    };
    expect((await saveAccessibility({ kind: "reading", value: reading })).reading).toEqual(reading);
    expect((await loadSettings(root)).settings.reading).toEqual(reading);
    const automatic = { typingSound: false };
    expect((await saveAccessibility({ kind: "feedback", value: automatic })).feedback).toEqual(
      automatic,
    );
    expect((await loadSettings(root)).settings.feedback).toEqual(automatic);
    const continuous = { typingSound: true, generationSoundPauseMs: 0 };
    expect((await saveAccessibility({ kind: "feedback", value: continuous })).feedback).toEqual(
      continuous,
    );
    expect((await loadSettings(root)).settings.feedback).toEqual(continuous);
    const feedback = { typingSound: false, generationSoundPauseMs: 20_000 };
    expect((await saveAccessibility({ kind: "feedback", value: feedback })).feedback).toEqual(
      feedback,
    );
    expect((await loadSettings(root)).settings.feedback).toEqual(feedback);
    const path = join(root, "settings.toml");
    const external = `${await readFile(path, "utf8")}\n# External edit\n`;
    await writeFile(path, external);
    const failure = await saveAccessibility({
      kind: "feedback",
      value: { typingSound: false },
    }).then(
      () => {
        throw new Error("Expected the external-edit conflict");
      },
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toContain("changed outside Goldfinch");
    expect(await readFile(path, "utf8")).toBe(external);
    expect(store.settings.feedback).toEqual(feedback);
  } finally {
    fetch.mockRestore();
    await handler.close();
    await rm(root, { recursive: true });
  }
});
