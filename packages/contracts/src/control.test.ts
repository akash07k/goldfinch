import { describe, expect, it } from "vite-plus/test";
import { validateBackendControl, validateParentControl } from "./control.js";

describe("native control messages", () => {
  it("accepts only status and nonempty failure details for Local network updates", () => {
    for (const message of [
      { type: "local-network-status", active: true },
      { type: "local-network-status", active: false, error: "Port in use" },
    ]) {
      expect(validateBackendControl(message)).toEqual(message);
    }
    for (const message of [
      { type: "local-network-status", active: false, error: "" },
      { type: "local-network-status", active: false, error: null },
      { type: "local-network-status", active: "true" },
      { type: "local-network-status", active: true, url: "http://127.0.0.1" },
    ]) {
      expect(() => validateBackendControl(message)).toThrow();
    }
  });

  it("validates classified feedback before native delivery", () => {
    const feedback = {
      kind: "tool-start",
      sessionId: "session",
      message: "Tool read started.",
      completion: false,
      speech: false,
      sound: true,
      soundOrder: "simultaneous",
      soundTheme: "",
    };
    const message = { type: "conversation-feedback", feedback };
    expect(validateBackendControl(message)).toEqual(message);
    const labeled = { ...feedback, sessionLabel: "Example: One" };
    expect(validateBackendControl({ ...message, feedback: labeled })).toEqual({
      ...message,
      feedback: labeled,
    });
    const provider = {
      kind: "completion",
      operationId: "operation",
      message: "Provider sign-in complete.",
      completion: false,
      speech: true,
      sound: true,
      soundOrder: "sound-first",
      soundTheme: "",
    };
    expect(validateBackendControl({ ...message, feedback: provider })).toEqual({
      ...message,
      feedback: provider,
    });
    for (const invalid of [
      { ...feedback, sessionId: "" },
      { ...feedback, sessionLabel: "" },
      { ...feedback, message: "" },
      { ...feedback, kind: "tool" },
      { ...feedback, soundOrder: "unknown" },
      { ...feedback, extra: true },
      { ...provider, kind: "input" },
      { ...provider, operationId: "" },
      { ...provider, foregroundMessage: "short" },
      { ...provider, sessionLabel: "Example" },
    ]) {
      expect(() => validateBackendControl({ ...message, feedback: invalid })).toThrow();
    }
  });

  it("validates local session name updates", () => {
    for (const message of [
      { type: "conversation-session-name", sessionId: "one", name: "Renamed" },
      { type: "conversation-session-name", sessionId: "one" },
    ]) {
      expect(validateBackendControl(message)).toEqual(message);
    }
    for (const message of [
      { type: "conversation-session-name", sessionId: "" },
      { type: "conversation-session-name", sessionId: "one", name: "" },
      { type: "conversation-session-name", sessionId: "one", name: null },
    ]) {
      expect(() => validateBackendControl(message)).toThrow();
    }
  });

  it("accepts supported parent and backend messages", () => {
    expect(validateParentControl({ type: "shutdown" })).toEqual({ type: "shutdown" });
    const start = {
      type: "start",
      dataRoot: "data",
      runDirectory: "logs",
      runId: "run",
      soundsDirectory: "sounds",
      frontendDirectory: "frontend",
      appVersion: "0.1.0",
    };
    expect(validateParentControl(start)).toEqual(start);
    expect(() => validateParentControl({ ...start, frontendDirectory: "" })).toThrow();
    expect(validateParentControl({ type: "enable-conversation-feedback" })).toEqual({
      type: "enable-conversation-feedback",
    });
    expect(validateBackendControl({ type: "conversation-feedback-enabled" })).toEqual({
      type: "conversation-feedback-enabled",
    });
    const begin = {
      type: "begin-session-deletion",
      requestId: "1",
      cwd: "cwd",
      sessionFile: "session",
      sessionId: "id",
    };
    expect(validateParentControl(begin)).toEqual(begin);
    expect(validateParentControl({ ...begin, token: "prepared" })).toEqual({
      ...begin,
      token: "prepared",
    });
    expect(
      validateParentControl({
        type: "finish-session-deletion",
        requestId: "2",
        token: "prepared",
        deleted: true,
      }),
    ).toMatchObject({ deleted: true });
    const finished = {
      type: "session-deletion-finished",
      requestId: "1",
      result: { status: "finished" },
    };
    expect(validateBackendControl(finished)).toEqual(finished);
    expect(validateBackendControl({ type: "log-level", debug: true })).toEqual({
      type: "log-level",
      debug: true,
    });
    expect(
      validateBackendControl({
        type: "ready",
        protocolVersion: 1,
        endpoint: "http://127.0.0.1:42",
      }),
    ).toEqual({ type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:42" });
    expect(
      validateBackendControl({
        type: "startup-failure",
        kind: "invalid-settings",
        message: "Invalid settings",
        path: "settings.toml",
      }).type,
    ).toBe("startup-failure");
    expect(
      validateBackendControl({
        type: "quit-state",
        sessions: [],
        drafts: { status: "ready", atRisk: 2 },
      }),
    ).toEqual({ type: "quit-state", sessions: [], drafts: { status: "ready", atRisk: 2 } });
    expect(
      validateBackendControl({
        type: "quit-state",
        sessions: [
          { sessionId: "a", cwd: "c", name: "First", queued: true },
          { sessionId: "b", cwd: "c" },
        ],
        drafts: { status: "error", message: "Missing history" },
      }).type,
    ).toBe("quit-state");
    expect(
      validateBackendControl({
        type: "quit-state",
        sessions: [],
        drafts: { status: "ready", atRisk: 0 },
        pendingDeletionShutdown: true,
        connectedFrontends: 2,
      }),
    ).toMatchObject({ pendingDeletionShutdown: true, connectedFrontends: 2 });
    expect(
      validateBackendControl({
        type: "quit-state",
        sessions: [],
        omitted: { sessions: 180, queued: 90 },
        drafts: { status: "ready", atRisk: 3 },
      }),
    ).toMatchObject({ omitted: { sessions: 180, queued: 90 } });
  });

  it.each([
    { type: "conversation-feedback-enabled", extra: true },
    {
      type: "quit-state",
      sessions: [],
      drafts: { status: "ready", atRisk: 0 },
      connectedFrontends: -1,
    },
    { type: "ready", protocolVersion: 2, endpoint: "http://127.0.0.1:42" },
    { type: "ready", protocolVersion: 1, endpoint: "http://localhost:42" },
    { type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:0" },
    { type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:65536" },
    { type: "ready", protocolVersion: 1, endpoint: "http://127.0.0.1:42", extra: true },
    { type: "startup-failure", kind: "unknown", message: "failure" },
    { type: "log-level", debug: "yes" },
    { type: "quit-state", sessions: [] },
    { type: "quit-state", sessions: [], drafts: { status: "ready", atRisk: -1 } },
    { type: "quit-state", sessions: [], drafts: { status: "error", message: "" } },
    {
      type: "quit-state",
      sessions: [],
      omitted: { sessions: 1, queued: 2 },
      drafts: { status: "ready", atRisk: 0 },
    },
    {
      type: "quit-state",
      sessions: [],
      drafts: { status: "ready", atRisk: 0 },
      pendingDeletionShutdown: "yes",
    },
    { type: "quit-state", session: null, drafts: { status: "ready", atRisk: 0 } },
    {
      type: "quit-state",
      sessions: [{ sessionId: "a", cwd: "c", name: null }],
      drafts: { status: "ready", atRisk: 0 },
    },
    {
      type: "quit-state",
      sessions: [{ sessionId: "a", cwd: "c", queued: null }],
      drafts: { status: "ready", atRisk: 0 },
    },
    {
      type: "quit-state",
      sessions: [{ sessionId: "", cwd: "c" }],
      drafts: { status: "ready", atRisk: 0 },
    },
    { type: "session-deletion-begun", requestId: "1", result: { status: "ready", token: "" } },
    { type: "session-deletion-finished", requestId: "", result: { status: "finished" } },
    { type: "session-deletion-finished", requestId: "1", result: { status: "error", message: "" } },
  ])("rejects malformed or unsupported backend messages %#", (message) => {
    expect(() => validateBackendControl(message)).toThrow();
  });

  it.each([
    { type: "shutdown", extra: true },
    { type: "set-debug", enabled: true },
    { type: "start", dataRoot: "missing fields" },
    { type: "begin-session-deletion", requestId: "1", cwd: "cwd", sessionFile: "file" },
    { type: "finish-session-deletion", requestId: "1", token: "" },
    { type: "finish-session-deletion", requestId: "1", token: "token", deleted: "yes" },
    { type: "unknown" },
  ])("rejects malformed or unsupported parent messages %#", (message) => {
    expect(() => validateParentControl(message)).toThrow();
  });
});
