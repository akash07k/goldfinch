import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { ModelRuntime, ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ConversationEvent } from "contracts";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";
import { within } from "../../../test-support/wait";

afterEach(cleanupFixtures);

function originalRefresh() {
  // oxlint-disable-next-line typescript/unbound-method -- The spy calls it with the original receiver.
  return ModelRuntime.prototype.refresh;
}

it("respects the switch and presence of PI_OFFLINE, including an empty value", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const original = originalRefresh();
  const automatic: AbortSignal[] = [];
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    if (!options?.signal) return original.call(this, options);
    automatic.push(options.signal);
    return Promise.resolve({ aborted: false, errors: new Map() });
  });
  let enabled = false;
  const conversation = createConversation(
    () => {},
    () => {},
    undefined,
    () => enabled,
  );
  const open = (name: string) => conversation.open(SessionManager.create(cwd, join(root, name)));
  try {
    delete process.env.PI_OFFLINE;
    await open("disabled");
    enabled = true;
    process.env.PI_OFFLINE = "";
    await open("offline");
    expect(automatic).toHaveLength(0);
    delete process.env.PI_OFFLINE;
    await open("enabled");
    expect(automatic).toHaveLength(1);
    expect(automatic[0]?.aborted).toBe(false);
  } finally {
    await conversation.close();
    refresh.mockRestore();
  }
});

it("cancels overlapping refreshes when disabled and only starts again for new sessions", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  delete process.env.PI_OFFLINE;
  const original = originalRefresh();
  const signals: AbortSignal[] = [];
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    const signal = options?.signal;
    if (!signal) return original.call(this, options);
    signals.push(signal);
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ aborted: true, errors: new Map() }), {
        once: true,
      });
    });
  });
  let enabled = true;
  const notices: ConversationEvent[] = [];
  const conversation = createConversation(
    (event) => notices.push(event),
    () => {},
    undefined,
    () => enabled,
  );
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  try {
    await conversation.open(first);
    await conversation.open(second);
    expect(signals).toHaveLength(2);
    enabled = false;
    conversation.cancelAutomaticRefresh();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    enabled = true;
    await conversation.open(first);
    expect(signals).toHaveLength(2);
    await conversation.open(SessionManager.create(cwd, join(root, "third")));
    expect(signals).toHaveLength(3);
    expect(notices.filter((event) => event.type === "conversation-notice")).toEqual([]);
  } finally {
    await conversation.close();
    refresh.mockRestore();
  }
});

it("does not restart a refresh canceled while the session is still opening", async () => {
  const { manager } = await fixture();
  delete process.env.PI_OFFLINE;
  const original = originalRefresh();
  let automatic = 0;
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    if (!options?.signal) return original.call(this, options);
    automatic++;
    return Promise.resolve({ aborted: false, errors: new Map() });
  });
  let enabled = true;
  const conversation = createConversation(
    (event) => {
      if (event.type !== "conversation-state") return;
      const request = event.session?.inputs[0];
      if (request?.method !== "project-trust") return;
      enabled = false;
      conversation.cancelAutomaticRefresh();
      enabled = true;
      conversation.respond({
        sessionId: request.sessionId,
        id: request.id,
        value: "trust-session",
      });
    },
    () => {},
    undefined,
    () => enabled,
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect(automatic).toBe(0);
  } finally {
    await conversation.close();
    refresh.mockRestore();
  }
});

it("serializes explicit refresh and reload, cancels on close, and waits for credential writes", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  delete process.env.PI_OFFLINE;
  const original = originalRefresh();
  const entered = Promise.withResolvers<ModelRuntime>();
  const signalReceived = Promise.withResolvers<void>();
  const settleEntered = Promise.withResolvers<void>();
  const settleRelease = Promise.withResolvers<void>();
  let explicitStarted = false;
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    const signal = options?.signal;
    if (!signal) {
      explicitStarted = true;
      return original.call(this, options);
    }
    entered.resolve(this);
    return new Promise((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          signalReceived.resolve();
          resolve({ aborted: true, errors: new Map() });
        },
        { once: true },
      );
    });
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let closing: Promise<void> | undefined;
  try {
    await conversation.open(manager);
    const runtime = await entered.promise;
    spyOn(runtime, "settleCredentialWrites").mockImplementation(async () => {
      settleEntered.resolve();
      await settleRelease.promise;
    });
    await rejects(conversation.reload(manager.getSessionId()), { message: /Wait/ });
    explicitStarted = false;
    const explicit = conversation.refreshProviderModels("anthropic");
    await Bun.sleep(10);
    expect(explicitStarted).toBe(false);
    closing = conversation.close();
    await signalReceived.promise;
    await explicit;
    await settleEntered.promise;
    let done = false;
    void closing.then(() => (done = true));
    await Bun.sleep(10);
    expect(done).toBe(false);
    settleRelease.resolve();
    await closing;
  } finally {
    settleRelease.resolve();
    await (closing ?? conversation.close());
    refresh.mockRestore();
  }
});

it("stops waiting for an interrupted session refresh while retaining the active operation", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let closing: Promise<void> | undefined;
  try {
    await conversation.open(manager);
    const runtime = await conversation.withDefaultsRuntime(
      cwd,
      manager.getSessionId(),
      async (context) => {
        if (!context) throw new Error("Missing session runtime");
        return context.runtime;
      },
    );
    const original = runtime.refresh.bind(runtime);
    const refresh = spyOn(runtime, "refresh").mockImplementation((options) => {
      if (!options?.signal || !options.providers?.includes("anthropic")) return original(options);
      expect(options.allowNetwork).toBe(false);
      entered.resolve();
      return release.promise.then(() => ({ aborted: true, errors: new Map() }));
    });
    try {
      const abort = new AbortController();
      const pending = conversation.refreshProviderModels("anthropic", abort.signal);
      await entered.promise;
      abort.abort();
      await rejects(pending, /cannot refresh/i);
      let closed = false;
      closing = conversation.close().then(() => {
        closed = true;
      });
      await Bun.sleep(10);
      expect(closed).toBe(false);
      release.resolve();
      await closing;
    } finally {
      refresh.mockRestore();
    }
  } finally {
    release.resolve();
    await (closing ?? conversation.close());
  }
});

it("includes a newly queued provider refresh in the Quit check", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    await conversation.open(manager);
    const pending = conversation.refreshProviderModels("anthropic");
    expect(conversation.prepareQuit()).toContainEqual({
      sessionId: manager.getSessionId(),
      cwd,
    });
    conversation.cancelQuit();
    await pending;
  } finally {
    await conversation.close();
  }
});

it("does not run a canceled refresh queued behind another refresh", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    await conversation.open(manager);
    const runtime = await conversation.withDefaultsRuntime(
      cwd,
      manager.getSessionId(),
      async (context) => {
        if (!context) throw new Error("Missing session runtime");
        return context.runtime;
      },
    );
    const original = runtime.refresh.bind(runtime);
    let calls = 0;
    const refresh = spyOn(runtime, "refresh").mockImplementation((options) => {
      if (!options?.providers?.includes("anthropic")) return original(options);
      calls++;
      entered.resolve();
      return release.promise.then(() => ({ aborted: false, errors: new Map() }));
    });
    try {
      const first = conversation.refreshProviderModels("anthropic");
      await entered.promise;
      const abort = new AbortController();
      const queued = conversation.refreshProviderModels("anthropic", abort.signal);
      abort.abort();
      await rejects(queued, /cannot refresh/i);
      expect(calls).toBe(1);
      release.resolve();
      await first;
      await Bun.sleep(0);
      expect(calls).toBe(1);
      expect(conversation.prepareQuit()).toEqual([]);
      conversation.cancelQuit();
    } finally {
      release.resolve();
      refresh.mockRestore();
    }
  } finally {
    release.resolve();
    await conversation.close();
  }
});

it("reports a 15-second timeout without blocking a usable session", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  delete process.env.PI_OFFLINE;
  const original = originalRefresh();
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    const signal = options?.signal;
    if (!signal) return original.call(this, options);
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ aborted: true, errors: new Map() }), {
        once: true,
      });
    });
  });
  const notice = Promise.withResolvers<string>();
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-notice") notice.resolve(event.message);
    },
    () => {},
  );
  // Hold back the refresh deadline so that the test can expire it without waiting.
  const schedule = globalThis.setTimeout;
  const expiries: Array<() => void> = [];
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
    handler: () => void,
    delay?: number,
  ) => {
    // Pi's file locks also schedule 15-second timers, which must keep running.
    if (delay !== 15_000 || !new Error().stack?.includes("conversation-provider-refresh"))
      return schedule(handler, delay);
    expiries.push(handler);
    return schedule(() => {}, delay);
  }) as typeof setTimeout);
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect((await conversation.catalog(manager.getSessionId())).all.length).toBeGreaterThan(0);
    expect(expiries).toHaveLength(1);
    expiries[0]!();
    expect(await within(notice.promise, "the timeout notice")).toBe(
      "Automatic provider catalog refresh timed out.",
    );
  } finally {
    timers.mockRestore();
    await conversation.close();
    refresh.mockRestore();
  }
});

it("reports refresh failures without discarding the usable session", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  delete process.env.PI_OFFLINE;
  const original = originalRefresh();
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    if (!options?.signal) return original.call(this, options);
    return Promise.resolve({ aborted: false, errors: new Map([["fixture", new Error("secret")]]) });
  });

  const observed = Promise.withResolvers<void>();
  const notices: string[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-notice") {
        notices.push(event.message);
        observed.resolve();
      }
    },
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    await observed.promise;
    expect(notices).toEqual(["Automatic provider catalog refresh failed."]);
    expect((await conversation.catalog(manager.getSessionId())).all.length).toBeGreaterThan(0);
    expect(conversation.snapshot().session?.status).toBe("ready");
  } finally {
    await conversation.close();
    refresh.mockRestore();
  }
});

it("keeps local models when Pi's actual remote catalog refresh fails", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  delete process.env.PI_OFFLINE;
  const guardedFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === "https://pi.dev" && url.pathname.startsWith("/api/models/providers/")) {
        requests++;
        return Promise.resolve(new Response("fixture failure", { status: 400 }));
      }
      return guardedFetch(input, init);
    },
    { preconnect: guardedFetch.preconnect },
  );
  const notice = Promise.withResolvers<string>();
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-notice") notice.resolve(event.message);
    },
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect(await notice.promise).toBe("Automatic provider catalog refresh failed.");
    expect(requests).toBeGreaterThan(0);
    expect((await conversation.catalog(manager.getSessionId())).all.length).toBeGreaterThan(0);
  } finally {
    await conversation.close();
    globalThis.fetch = guardedFetch;
  }
});
