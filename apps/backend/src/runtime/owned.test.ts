import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import type { BackendControl } from "contracts";
import { encodeBackendControl } from "../control/messages";
import { CredentialSettlementError } from "../pi/conversation/lifecycle/conversation-runtime";
import { waitFor } from "../test-support/wait";
import { BackendRuntimeError, BackendStartupError } from "./startup";
import { boundedQuitState } from "./quit-state";
import { feedback, feedbackFixture, fixture, frame, idleQuit, start } from "./owned-test-fixture";

describe("owned backend lifecycle", () => {
  it("sends the latest Local network status after readiness and forwards later changes", async () => {
    let publish: ((status: { active: boolean; error?: string }) => void) | undefined;
    const restored = Promise.withResolvers<void>();
    const updated = Promise.withResolvers<void>();
    const test = fixture(
      async (_request, _signal, _report, _debug, _feedback, _remote, onStatus) => {
        publish = onStatus;
        onStatus?.({ active: true });
        onStatus?.({ active: false, error: "Port in use" });
        return { ...idleQuit, endpoint: "http://127.0.0.1:42", debug: false, async close() {} };
      },
      (message) => {
        if (message.type !== "local-network-status") return;
        if (message.error) restored.resolve();
        else updated.resolve();
      },
    );
    try {
      await test.held;
      test.input.write(frame(start));
      await restored.promise;
      expect(test.sent.map((message) => message.type)).toEqual([
        "owner-held",
        "log-level",
        "ready",
        "local-network-status",
      ]);
      expect(test.sent.at(-1)).toEqual({
        type: "local-network-status",
        active: false,
        error: "Port in use",
      });
      if (!publish) throw new Error("Missing network status callback");
      publish({ active: true });
      await updated.promise;
      expect(test.sent.at(-1)).toEqual({ type: "local-network-status", active: true });
    } finally {
      test.input.end();
      await test.running;
    }
  });

  it("fails the owned backend if the status cannot be delivered", async () => {
    const test = fixture(
      async (_request, _signal, _report, _debug, _feedback, _remote, onStatus) => {
        onStatus?.({ active: true });
        return { ...idleQuit, endpoint: "http://127.0.0.1:42", debug: false, async close() {} };
      },
      (message) => {
        if (message.type === "local-network-status") throw new Error("Status delivery failed");
      },
    );
    await test.held;
    test.input.write(frame(start));
    await rejects(test.running, /Status delivery failed/);
    expect(test.ownerClosed()).toBe(true);
  });

  it("keeps a Quit inventory at the byte limit and identifies one over it", () => {
    const session = { sessionId: "one", cwd: "C:\\", name: "" };
    const state = {
      type: "quit-state" as const,
      sessions: [session],
      drafts: { status: "ready" as const },
    };
    const base = Buffer.byteLength(JSON.stringify(state), "utf8");
    session.name = "x".repeat(16 * 1024 - base);
    expect(boundedQuitState(state)).toEqual(state);
    session.name += "x";
    const bounded = boundedQuitState(state);
    expect(bounded.sessions).toEqual([]);
    expect(bounded.omitted).toEqual({ sessions: 1, queued: 0 });
    expect(encodeBackendControl(bounded).byteLength).toBeLessThanOrEqual(16 * 1024 + 4);
  });

  it("bounds oversized individual entries and draft errors without hiding their risks", () => {
    const state = boundedQuitState({
      type: "quit-state",
      sessions: [{ sessionId: "one", cwd: "C:\\", name: "\\".repeat(40000), queued: true }],
      drafts: { status: "error", message: "\\".repeat(40000) },
    });
    expect(encodeBackendControl(state).byteLength).toBeLessThanOrEqual(16 * 1024 + 4);
    expect(state.sessions).toEqual([]);
    expect(state.omitted).toEqual({ sessions: 1, queued: 1 });
    expect(state.drafts.status).toBe("error");
    if (state.drafts.status === "error") {
      expect(state.drafts.message).toContain("[Details shortened.]");
    }
  });

  it("keeps an oversized Quit inventory cancellable without losing risk totals", async () => {
    const sentQuit = Promise.withResolvers<Extract<BackendControl, { type: "quit-state" }>>();
    const canceled = Promise.withResolvers<void>();
    let paused = false;
    let closed = false;
    const sessions = Array.from({ length: 180 }, (_, index) => ({
      sessionId: `session-${index}`,
      cwd: "C:\\project",
      name: "🦜".repeat(120),
      ...(index % 2 === 0 ? { queued: true } : {}),
    }));
    const test = fixture(
      async () => ({
        ...idleQuit,
        endpoint: "http://127.0.0.1:42",
        debug: false,
        async prepareQuit() {
          paused = true;
          return { sessions, drafts: { status: "ready" as const } };
        },
        cancelQuit() {
          paused = false;
        },
        async close() {
          closed = true;
        },
      }),
      (message) => {
        if (message.type === "quit-state") {
          encodeBackendControl(message);
          sentQuit.resolve(message);
        }
        if (message.type === "quit-canceled") canceled.resolve();
      },
    );
    try {
      await test.held;
      test.input.write(frame(start));
      await test.ready;
      test.input.write(frame({ type: "prepare-quit" }));
      const state = await Promise.race([
        sentQuit.promise,
        test.running.then(() => {
          throw new Error("Backend stopped before Quit confirmation");
        }),
      ]);
      expect(state.drafts).toEqual({ status: "ready" });
      expect(state.sessions.length).toBeLessThan(sessions.length);
      expect(state).toMatchObject({
        omitted: {
          sessions: sessions.length - state.sessions.length,
          queued: 90 - state.sessions.filter((session) => session.queued).length,
        },
      });
      expect(paused).toBe(true);
      expect(closed).toBe(false);
      test.input.write(frame({ type: "cancel-quit" }));
      await canceled.promise;
      expect(paused).toBe(false);
    } finally {
      test.input.end();
      await test.running.catch(() => {});
    }
  });

  it("rejects feedback activation before backend readiness", async () => {
    const test = fixture(async () => {
      throw new Error("Unexpected startup");
    });
    await test.held;
    test.input.write(frame({ type: "enable-conversation-feedback" }));
    await rejects(test.running, /before readiness/);
    expect(test.ownerClosed()).toBe(true);
  });

  it("sends classified feedback only after the native owner enables it", async () => {
    const test = feedbackFixture();
    const { sessionId: _sessionId, ...providerFeedback } = {
      ...feedback,
      kind: "completion" as const,
      operationId: "operation",
      message: "Provider sign-in complete.",
    };
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    test.publish(feedback);
    await test.enable();
    expect(test.sent).toContainEqual({
      type: "conversation-feedback-enabled",
      soundMuted: false,
      progressSpeechMuted: false,
    });
    test.publish(feedback);
    test.publish(providerFeedback);
    test.input.end();
    await test.running;
    expect(
      test.sent.filter(
        (message) =>
          message.type === "conversation-feedback-enabled" ||
          message.type === "conversation-feedback",
      ),
    ).toEqual([
      { type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false },
      { type: "conversation-feedback", feedback },
      { type: "conversation-feedback", feedback: providerFeedback },
    ]);
  });

  it("sends saved mute preferences before forwarding enabled feedback", async () => {
    const test = feedbackFixture(undefined, { soundMuted: true, progressSpeechMuted: true });
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    await test.enable();
    test.publish(feedback);
    test.input.end();
    await test.running;
    expect(
      test.sent.filter(
        (message) =>
          message.type === "conversation-feedback-enabled" ||
          message.type === "conversation-feedback",
      ),
    ).toEqual([
      { type: "conversation-feedback-enabled", soundMuted: true, progressSpeechMuted: true },
      { type: "conversation-feedback", feedback },
    ]);
  });

  it("reports a feedback transport failure without exposing the underlying error", async () => {
    const test = feedbackFixture((message) => {
      if (message.type === "conversation-feedback") throw new Error("private diagnostic");
    });
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    await test.enable();
    test.publish(feedback);
    test.input.end();
    await test.running;
    expect(test.sent).toContainEqual({
      type: "backend-failure",
      message: "Cannot send native feedback.",
    });
  });

  it("reports readiness and cleans up on parent EOF", async () => {
    let closed = false;
    const test = fixture(async () => ({
      ...idleQuit,
      endpoint: "http://127.0.0.1:42",
      debug: true,
      async close() {
        closed = true;
      },
    }));
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    expect(test.sent.map((message) => message.type)).toEqual(["owner-held", "log-level", "ready"]);
    test.input.end();
    await test.running;
    expect(closed).toBe(true);
    expect(test.ownerClosed()).toBe(true);
  });

  it("cancels a pending startup on parent EOF without reporting readiness", async () => {
    const started = Promise.withResolvers<void>();
    const test = fixture(async (_request, signal) => {
      started.resolve();
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      signal.throwIfAborted();
      throw new Error("Unexpected startup");
    });
    await test.held;
    test.input.write(frame(start));
    await started.promise;
    test.input.end();
    await test.running;
    expect(test.sent.map((message) => message.type)).toEqual(["owner-held"]);
    expect(test.ownerClosed()).toBe(true);
  });

  it("reports a structured startup failure and exits", async () => {
    const test = fixture(async () => {
      throw new BackendStartupError(
        "invalid-settings",
        "Invalid settings.",
        "settings.toml",
        new Error("private"),
      );
    });
    await test.held;
    test.input.write(frame(start));
    await rejects(test.running, /Invalid settings/);
    expect(test.sent[1]).toEqual({
      type: "startup-failure",
      kind: "invalid-settings",
      message: "Invalid settings.",
      path: "settings.toml",
    });
    expect(test.ownerClosed()).toBe(true);
  });

  it("retains ownership and reports a failed shutdown", async () => {
    const test = fixture(async () => ({
      ...idleQuit,
      endpoint: "http://127.0.0.1:42",
      debug: false,
      async close() {
        throw new Error("Cannot stop");
      },
    }));
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    test.input.end();
    await rejects(test.running, /Cannot stop/);
    expect(test.sent.at(-1)?.type).toBe("backend-failure");
    expect(test.ownerClosed()).toBe(false);
  });

  it.each(["settlement", "settlement and logging"])(
    "reports %s failures without exposing their details",
    async (scenario) => {
      const credentialError = new CredentialSettlementError([new Error("private diagnostic")]);
      const failure =
        scenario === "settlement"
          ? credentialError
          : new AggregateError(
              [credentialError, new Error("private log detail")],
              "Shutdown failed",
            );
      const test = fixture(async () => ({
        ...idleQuit,
        endpoint: "http://127.0.0.1:42",
        debug: false,
        async close() {
          throw failure;
        },
      }));
      await test.held;
      test.input.write(frame(start));
      await test.ready;
      test.input.end();
      await rejects(test.running, (error) => error === failure);
      expect(test.sent.at(-1)).toEqual({
        type: "backend-failure",
        message: "Cannot finish waiting for Pi credential writes.",
      });
      expect(test.ownerClosed()).toBe(false);
    },
  );

  it("reports backend logging failures through the owned channel", async () => {
    let report: ((error: Error) => void) | undefined;
    const test = fixture(async (_request, _signal, callback) => {
      report = callback;
      return {
        ...idleQuit,
        endpoint: "http://127.0.0.1:42",
        debug: false,
        async close() {},
      };
    });
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    report!(new BackendRuntimeError("logging", new Error("private diagnostic")));
    test.input.end();
    await test.running;
    expect(test.sent.at(-1)).toEqual({
      type: "backend-failure",
      message: "Backend logging failed.",
    });
  });

  it("sends subsequent debug changes over the native control channel", async () => {
    let update: ((debug: boolean) => Promise<void>) | undefined;
    const test = fixture(async (_request, _signal, _report, setNativeDebug) => {
      update = setNativeDebug;
      return {
        ...idleQuit,
        endpoint: "http://127.0.0.1:42",
        debug: false,
        async close() {},
      };
    });
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    await update!(true);
    expect(test.sent.at(-1)).toEqual({ type: "log-level", debug: true });
    test.input.end();
    await test.running;
  });

  it("rejects malformed parent controls without starting the backend", async () => {
    let started = false;
    const test = fixture(async () => {
      started = true;
      throw new Error("Unexpected startup");
    });
    await test.held;
    test.input.end(frame({ type: "start" }));
    await rejects(test.running);
    expect(started).toBe(false);
    expect(test.ownerClosed()).toBe(true);
  });

  it("checks and cancels Quit over the existing control channel", async () => {
    let paused = false;
    const test = fixture(async () => ({
      ...idleQuit,
      endpoint: "http://127.0.0.1:42",
      debug: false,
      async prepareQuit() {
        paused = true;
        return {
          sessions: [
            { sessionId: "session", cwd: "project" },
            { sessionId: "second", cwd: "project", name: "Second" },
          ],
          drafts: { status: "ready" as const },
          pendingDeletionShutdown: true,
        };
      },
      cancelQuit() {
        paused = false;
      },
      async close() {},
    }));
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    test.input.write(frame({ type: "prepare-quit" }));
    await waitFor(() => test.sent.some((message) => message.type === "quit-state"), "quit-state");
    expect(paused).toBe(true);
    expect(test.sent.at(-1)).toEqual({
      type: "quit-state",
      sessions: [
        { sessionId: "session", cwd: "project" },
        { sessionId: "second", cwd: "project", name: "Second" },
      ],
      drafts: { status: "ready" },
      pendingDeletionShutdown: true,
    });
    test.input.write(frame({ type: "cancel-quit" }));
    await waitFor(
      () => test.sent.some((message) => message.type === "quit-canceled"),
      "quit-canceled",
    );
    expect(paused).toBe(false);
    test.input.end();
    await test.running;
  });

  it("reserves and releases session deletion over the owned channel", async () => {
    let active = false;
    const test = fixture(async () => ({
      ...idleQuit,
      endpoint: "http://127.0.0.1:42",
      debug: false,
      async beginDeletion(request) {
        expect(request).toMatchObject({
          cwd: "cwd",
          sessionFile: "file",
          sessionId: "session",
          token: "prepared",
        });
        active = true;
        return "reservation";
      },
      async finishDeletion(token, deleted) {
        if (token !== "reservation") throw new Error("Invalid reservation");
        expect(deleted).toBe(true);
        active = false;
      },
      async close() {},
    }));
    await test.held;
    test.input.write(frame(start));
    await test.ready;
    test.input.write(
      frame({
        type: "begin-session-deletion",
        requestId: "begin",
        cwd: "cwd",
        sessionFile: "file",
        sessionId: "session",
        token: "prepared",
      }),
    );
    await waitFor(
      () => test.sent.some((message) => message.type === "session-deletion-begun"),
      "session-deletion-begun",
    );
    expect(active).toBe(true);
    expect(test.sent.at(-1)).toEqual({
      type: "session-deletion-begun",
      requestId: "begin",
      result: { status: "ready", token: "reservation" },
    });
    test.input.write(frame({ type: "finish-session-deletion", requestId: "bad", token: "bad" }));
    await waitFor(
      () => test.sent.some((message) => message.type === "session-deletion-finished"),
      "session-deletion-finished",
    );
    expect(test.sent.at(-1)).toEqual({
      type: "session-deletion-finished",
      requestId: "bad",
      result: { status: "error", message: "Invalid reservation" },
    });
    expect(active).toBe(true);
    test.input.write(
      frame({
        type: "finish-session-deletion",
        requestId: "done",
        token: "reservation",
        deleted: true,
      }),
    );
    await waitFor(
      () => test.sent.some((message) => "requestId" in message && message.requestId === "done"),
      "the accepted deletion to finish",
    );
    expect(test.sent.at(-1)).toEqual({
      type: "session-deletion-finished",
      requestId: "done",
      result: { status: "finished" },
    });
    expect(active).toBe(false);
    test.input.end();
    await test.running;
  });
});
