import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import { saveComposerSendKey, saveDebug, subscribeFoundation } from "./foundation";
import { requestJson, setRemoteMode } from "./http";
import { subscribeNotificationEvents } from "../notifications/notification-client";
import { subscribeQuestionRecoveryChanges } from "../questions/question-recovery-events";
import { sessionPathKey, setBackendPathStyle } from "../sessions/session-path";

class EventSourceFixture extends EventTarget {
  static current: EventSourceFixture;
  closed = false;
  readonly url: string;
  readonly withCredentials: boolean;
  constructor(url: string, options?: EventSourceInit) {
    super();
    this.url = url;
    this.withCredentials = options?.withCredentials ?? false;
    EventSourceFixture.current = this;
  }
  close() {
    this.closed = true;
  }
}

afterEach(() => {
  setRemoteMode(false);
  setBackendPathStyle("windows");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("foundation communication", () => {
  it("forwards saved-answer invalidations only from the active stream", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const changed = vi.fn();
    const unsubscribe = subscribeQuestionRecoveryChanges(changed);
    const close = subscribeFoundation(vi.fn(), vi.fn(), vi.fn());
    const source = EventSourceFixture.current;
    source.dispatchEvent(new MessageEvent("question-recovery-change", { data: "{}" }));
    expect(changed).toHaveBeenCalledOnce();
    close();
    source.dispatchEvent(new MessageEvent("question-recovery-change", { data: "{}" }));
    expect(changed).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("receives notification invalidations on the existing stream", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const notification = vi.fn();
    const unsubscribe = subscribeNotificationEvents(notification);
    const close = subscribeFoundation(vi.fn(), vi.fn(), vi.fn());
    const source = EventSourceFixture.current;
    for (const name of ["change", "pending-change", "error"])
      source.dispatchEvent(new MessageEvent(`notification-${name}`, { data: "{}" }));
    expect(notification.mock.calls.map(([event]) => event)).toEqual([
      "change",
      "pending-change",
      "error",
    ]);
    unsubscribe();
    close();
  });

  it("uses one subscription, validates state and closes it", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const state = vi.fn();
    const connection = vi.fn();
    const error = vi.fn();
    const close = subscribeFoundation(state, connection, error);
    const source = EventSourceFixture.current;
    expect(source.url).toBe("/api/events");
    source.dispatchEvent(new Event("open"));
    expect(connection).toHaveBeenLastCalledWith("connecting");
    source.dispatchEvent(
      new MessageEvent("foundation-state", {
        data: JSON.stringify({
          type: "foundation-state",
          appVersion: "0.1.0",
          settings: defaultSettings,
        }),
      }),
    );
    expect(state).toHaveBeenCalledOnce();
    expect(connection).toHaveBeenLastCalledWith("connected");
    source.dispatchEvent(new MessageEvent("foundation-state", { data: '{"type":"invalid"}' }));
    expect(state).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalled();
    source.dispatchEvent(new Event("error"));
    expect(connection).toHaveBeenLastCalledWith("reconnecting");
    source.dispatchEvent(new Event("open"));
    expect(connection).toHaveBeenLastCalledWith("connecting");
    close();
    expect(source.closed).toBe(true);
  });

  it("keeps reporting the first connection until state arrives", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const connection = vi.fn();
    const close = subscribeFoundation(vi.fn(), connection, vi.fn());
    EventSourceFixture.current.dispatchEvent(new Event("error"));
    expect(connection.mock.calls).toEqual([["connecting"]]);
    close();
  });

  it("receives conversation events on the existing stream and rejects mismatched payloads", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const conversation = vi.fn();
    const error = vi.fn();
    const invalid = vi.fn();
    const connection = vi.fn();
    const close = subscribeFoundation(vi.fn(), connection, error, conversation, invalid);
    const source = EventSourceFixture.current;
    const state = { type: "conversation-state", session: null };
    const notice = {
      type: "conversation-notice",
      sessionId: "session",
      level: "info",
      message: "Ready",
    };
    const feedback = {
      type: "conversation-feedback",
      sessionId: "session",
      kind: "steering-queued",
    };
    const usage = {
      type: "conversation-context-usage",
      sessionId: "session",
      contextUsage: { tokens: 123, contextWindow: 1000, percent: 12.3 },
    };
    source.dispatchEvent(
      new MessageEvent("foundation-state", {
        data: JSON.stringify({
          type: "foundation-state",
          appVersion: "0.1.0",
          settings: defaultSettings,
        }),
      }),
    );
    source.dispatchEvent(new MessageEvent("conversation-state", { data: JSON.stringify(state) }));
    source.dispatchEvent(new MessageEvent("conversation-notice", { data: JSON.stringify(notice) }));
    source.dispatchEvent(
      new MessageEvent("conversation-feedback", { data: JSON.stringify(feedback) }),
    );
    source.dispatchEvent(
      new MessageEvent("conversation-context-usage", { data: JSON.stringify(usage) }),
    );
    source.dispatchEvent(new MessageEvent("conversation-event", { data: JSON.stringify(state) }));
    expect(conversation.mock.calls.map(([event]) => event)).toEqual([
      state,
      notice,
      feedback,
      usage,
    ]);
    expect(error).not.toHaveBeenCalled();
    expect(invalid).toHaveBeenCalledOnce();
    expect(connection).toHaveBeenLastCalledWith("connecting");
    source.dispatchEvent(new MessageEvent("conversation-state", { data: JSON.stringify(state) }));
    expect(connection).toHaveBeenLastCalledWith("connected");
    close();
  });

  it("receives and validates discovery on the existing stream when requested", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const discovery = vi.fn();
    const invalid = vi.fn();
    const close = subscribeFoundation(
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      undefined,
      discovery,
      invalid,
    );
    const source = EventSourceFixture.current;
    expect(source.url).toBe("/api/events?discovery=1");
    const conversation = { type: "conversation-state", session: null };
    source.dispatchEvent(
      new MessageEvent("conversation-state", { data: JSON.stringify(conversation) }),
    );
    source.dispatchEvent(
      new MessageEvent("conversation-state", { data: JSON.stringify(conversation) }),
    );
    const snapshot = { type: "session-discovery", directories: [], errors: [] };
    source.dispatchEvent(new MessageEvent("session-discovery", { data: JSON.stringify(snapshot) }));
    expect(discovery).toHaveBeenCalledWith(snapshot);
    expect(discovery).toHaveBeenCalledOnce();
    source.dispatchEvent(new MessageEvent("session-discovery", { data: "{}" }));
    expect(invalid).toHaveBeenCalledOnce();
    close();
    expect(source.closed).toBe(true);
  });

  it("supports discovery without a conversation subscriber", () => {
    vi.stubGlobal("EventSource", EventSourceFixture);
    const discovery = vi.fn();
    const close = subscribeFoundation(vi.fn(), vi.fn(), vi.fn(), undefined, undefined, discovery);
    EventSourceFixture.current.dispatchEvent(
      new MessageEvent("session-discovery", {
        data: JSON.stringify({ type: "session-discovery", directories: [], errors: [] }),
      }),
    );
    expect(discovery).toHaveBeenCalledOnce();
    close();
  });

  it("claims a remote controller and fences actions when the event stream disconnects", async () => {
    setRemoteMode(true);
    vi.stubGlobal("EventSource", EventSourceFixture);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ id: "lease" }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const connection = vi.fn();
    const close = subscribeFoundation(vi.fn(), connection, vi.fn());
    try {
      await vi.waitFor(() => {
        expect(EventSourceFixture.current.url).toContain("controller=lease");
        expect(EventSourceFixture.current.closed).toBe(false);
      });
      const source = EventSourceFixture.current;
      expect(source.withCredentials).toBe(true);
      source.dispatchEvent(
        new MessageEvent("foundation-state", {
          data: JSON.stringify({
            type: "foundation-state",
            appVersion: "0.1.0",
            pathStyle: "posix",
            settings: defaultSettings,
          }),
        }),
      );
      expect(sessionPathKey("/home/User")).not.toBe(sessionPathKey("/home/user"));
      source.dispatchEvent(new Event("error"));
      expect(source.closed).toBe(true);
      expect(connection).toHaveBeenLastCalledWith("reconnecting", undefined);
      await expect(requestJson("/api/action", "Failed")).rejects.toThrow("not connected");
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    } finally {
      close();
    }
  });

  it("reports shutdown only when it is received on the active remote stream", async () => {
    setRemoteMode(true);
    vi.stubGlobal("EventSource", EventSourceFixture);
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ id: "lease" }))
        .mockResolvedValueOnce(Response.json({ ok: true })),
    );
    const error = vi.fn();
    const close = subscribeFoundation(vi.fn(), vi.fn(), error);
    try {
      await vi.waitFor(() => {
        expect(EventSourceFixture.current.url).toContain("controller=lease");
        expect(EventSourceFixture.current.closed).toBe(false);
      });
      const source = EventSourceFixture.current;
      source.dispatchEvent(new MessageEvent("backend-shutdown", { data: "{}" }));
      expect(error).toHaveBeenLastCalledWith("Received an invalid backend shutdown notification.");
      source.dispatchEvent(
        new MessageEvent("backend-shutdown", { data: '{"type":"backend-shutdown"}' }),
      );
      expect(error).toHaveBeenLastCalledWith(
        "The backend is shutting down. Your saved drafts remain on this device.",
      );
      source.dispatchEvent(new Event("error"));
      error.mockClear();
      source.dispatchEvent(
        new MessageEvent("backend-shutdown", { data: '{"type":"backend-shutdown"}' }),
      );
      expect(error).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it("requests its selected session when a remote stream reconnects", async () => {
    vi.useFakeTimers();
    setRemoteMode(true);
    vi.stubGlobal("EventSource", EventSourceFixture);
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ id: "first" }))
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(Response.json({ id: "second" }))
        .mockResolvedValueOnce(Response.json({ ok: true })),
    );
    let selected = "session-a";
    const close = subscribeFoundation(
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      undefined,
      undefined,
      undefined,
      () => selected,
    );
    try {
      await vi.waitFor(() => expect(EventSourceFixture.current.url).toContain("controller=first"));
      expect(EventSourceFixture.current.url).toContain("session=session-a");
      selected = "session-b";
      EventSourceFixture.current.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(EventSourceFixture.current.url).toContain("controller=second");
      expect(EventSourceFixture.current.url).toContain("session=session-b");
    } finally {
      close();
    }
  });

  it("reconnects when an event stream is half-open despite successful heartbeats", async () => {
    vi.useFakeTimers();
    setRemoteMode(true);
    vi.stubGlobal("EventSource", EventSourceFixture);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json(url === "/api/controller" ? { id: "watchdog" } : { ok: true }),
      ),
    );
    const connection = vi.fn();
    const error = vi.fn();
    const close = subscribeFoundation(vi.fn(), connection, error);
    try {
      await vi.waitFor(() =>
        expect(EventSourceFixture.current.url).toContain("controller=watchdog"),
      );
      const source = EventSourceFixture.current;
      source.dispatchEvent(
        new MessageEvent("foundation-state", {
          data: JSON.stringify({
            type: "foundation-state",
            appVersion: "0.1.0",
            pathStyle: "windows",
            settings: defaultSettings,
          }),
        }),
      );
      await vi.advanceTimersByTimeAsync(20_000);
      source.dispatchEvent(new MessageEvent("heartbeat", { data: "{}" }));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(source.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(source.closed).toBe(true);
      expect(connection).toHaveBeenLastCalledWith(
        "reconnecting",
        "The remote event stream stopped responding.",
      );
      expect(error).toHaveBeenCalledWith("The remote event stream stopped responding.");
    } finally {
      close();
    }
  });

  it("does not accept remote state without backend path rules", async () => {
    setRemoteMode(true);
    vi.stubGlobal("EventSource", EventSourceFixture);
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ id: "lease" }))
        .mockResolvedValueOnce(Response.json({ ok: true })),
    );
    const state = vi.fn();
    const connection = vi.fn();
    const error = vi.fn();
    const close = subscribeFoundation(state, connection, error);
    try {
      await vi.waitFor(() => expect(EventSourceFixture.current.url).toContain("controller=lease"));
      const source = EventSourceFixture.current;
      source.dispatchEvent(
        new MessageEvent("foundation-state", {
          data: JSON.stringify({
            type: "foundation-state",
            appVersion: "0.1.0",
            settings: defaultSettings,
          }),
        }),
      );
      expect(source.closed).toBe(true);
      expect(state).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        "The backend did not report its path rules. Use matching Goldfinch builds.",
      );
      expect(connection).not.toHaveBeenCalledWith("connected");
    } finally {
      close();
    }
  });

  it("sends a debug action once and returns the validated result", async () => {
    const result = {
      settings: { ...defaultSettings, logging: { debug: true } },
      nativeLogLevel: "sent",
    };
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(result), { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    expect(await saveDebug(true)).toEqual(result);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "/api/settings/debug",
      expect.objectContaining({ method: "POST", body: '{"debug":true,"fullPayload":false}' }),
    );
  });

  it("surfaces a settings conflict without retrying", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ error: { code: "settings-save-failed", message: "Settings changed" } }),
          { status: 500, headers: { "content-type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(saveDebug(true)).rejects.toThrow("Settings changed");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("saves the composer key preference and validates the returned settings", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ...defaultSettings, composer: { sendKey: "ctrl-enter" } })),
      );
    vi.stubGlobal("fetch", fetch);
    expect(await saveComposerSendKey("ctrl-enter")).toEqual({
      ...defaultSettings,
      composer: { sendKey: "ctrl-enter" },
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/settings/composer",
      expect.objectContaining({ method: "POST", body: '{"sendKey":"ctrl-enter"}' }),
    );
    fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          ...defaultSettings,
          composer: { sendKey: "ctrl-enter", busySend: "followUp" },
        }),
      ),
    );
    expect((await saveComposerSendKey("ctrl-enter", "followUp")).composer?.busySend).toBe(
      "followUp",
    );
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/settings/composer",
      expect.objectContaining({ body: '{"sendKey":"ctrl-enter","busySend":"followUp"}' }),
    );
    fetch.mockResolvedValue(
      new Response(JSON.stringify({ ...defaultSettings, composer: { sendKey: "invalid" } })),
    );
    await expect(saveComposerSendKey("enter")).rejects.toThrow();
  });
});
