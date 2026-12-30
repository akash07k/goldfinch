import { expect, it } from "vite-plus/test";
import {
  validateConversationEvent,
  validateOpenConversation,
  validatePromptConversation,
} from "./conversation.js";

it("validates selection correlation without changing the folder-free chat contract", () => {
  const open = { cwd: "C:\\project", selectionId: "switch" };
  const state = { type: "conversation-state", session: null, selectionId: "switch" };
  expect(validateOpenConversation(open)).toEqual(open);
  expect(validateConversationEvent(state)).toEqual(state);
  expect(validateOpenConversation({ chat: true })).toEqual({ chat: true });
  expect(() => validateOpenConversation({ ...open, selectionId: "" })).toThrow();
  expect(() => validateConversationEvent({ ...state, selectionId: "" })).toThrow();
  expect(() => validateOpenConversation({ chat: true, selectionId: "switch" })).toThrow();
});

it("accepts attachment-only prompts and rejects invalid attachment data", () => {
  const image = { type: "image", mimeType: "image/png", data: "aGVsbG8=" };
  const prompt = { sessionId: "session", text: "", attachments: [image] };
  expect(validatePromptConversation(prompt)).toEqual(prompt);
  // Large enough to overflow a backtracking repeated-group pattern.
  const large = { ...prompt, attachments: [{ ...image, data: "AAAA".repeat(9_000_000) }] };
  expect(validatePromptConversation(large)).toBe(large);
  for (const invalid of [
    { sessionId: "session", text: "", attachments: [] },
    { ...prompt, attachments: [{ ...image, data: "not base64" }] },
    { ...prompt, attachments: [{ ...image, data: "aGVsbG8" }] },
    { ...prompt, attachments: [{ ...image, data: "aGVs=G8=" }] },
    { ...prompt, attachments: [{ ...image, mimeType: "image/unknown" }] },
    { ...prompt, attachments: [{ type: "file", path: "" }] },
  ]) {
    expect(() => validatePromptConversation(invalid)).toThrow();
  }
});

it("validates optional live response outcomes", () => {
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  expect(validateConversationEvent({ type: "conversation-state", session })).toBeDefined();
  for (const status of ["finished", "failed", "stopped"]) {
    const event = {
      type: "conversation-state",
      session: { ...session, responseOutcome: { id: "outcome", status } },
    };
    expect(validateConversationEvent(event)).toEqual(event);
  }
  for (const outcome of [
    { id: "", status: "failed" },
    { id: "outcome", status: "unknown" },
    { id: "outcome", status: "failed", extra: true },
  ]) {
    expect(() =>
      validateConversationEvent({
        type: "conversation-state",
        session: { ...session, responseOutcome: outcome },
      }),
    ).toThrow();
  }
});

it("preserves session-owned question forms in conversation snapshots", () => {
  const question = {
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: {
        fieldOrder: ["choice"],
        properties: { choice: { type: "string", enum: ["one"] } },
      },
    },
  };
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    questions: [question],
    diagnostics: [],
    entries: [],
  };
  const event = { type: "conversation-state", session };
  expect(validateConversationEvent(event)).toEqual(event);
  expect(() =>
    validateConversationEvent({
      ...event,
      session: { ...session, questions: [{ ...question, toolCallId: "" }] },
    }),
  ).toThrow();
});

it("validates retained Pi queue snapshots", () => {
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const queues = { steering: ["same", "same"], followUp: ["later"] };
  const event = { type: "conversation-state", session: { ...session, queues } };
  expect(validateConversationEvent(event)).toEqual(event);
  expect(() =>
    validateConversationEvent({
      type: "conversation-state",
      session: { ...session, queues: { steering: [1], followUp: [] } },
    }),
  ).toThrow();
});

it("validates session-scoped extension text", () => {
  const session = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
    extensionUI: {
      statuses: [{ key: "status", text: "ready" }],
      workingMessage: "working",
      title: "extension title",
      widgets: [{ key: "widget", lines: ["first", "second"], placement: "belowEditor" }],
    },
  };
  const event = { type: "conversation-state", session };
  expect(validateConversationEvent(event)).toEqual(event);
  expect(() =>
    validateConversationEvent({
      ...event,
      session: { ...session, extensionUI: { ...session.extensionUI, title: "" } },
    }),
  ).toThrow();
  expect(() =>
    validateConversationEvent({
      ...event,
      session: {
        ...session,
        extensionUI: {
          ...session.extensionUI,
          widgets: [{ key: "w", lines: [], placement: "bad" }],
        },
      },
    }),
  ).toThrow();
});

it("validates submission and queue feedback events", () => {
  for (const kind of ["submission", "steering-queued", "follow-up-queued"]) {
    const event = { type: "conversation-feedback", sessionId: "session", kind };
    expect(validateConversationEvent(event)).toEqual(event);
  }
  for (const event of [
    { type: "conversation-feedback", sessionId: "", kind: "submission" },
    { type: "conversation-feedback", sessionId: "session", kind: "unknown" },
    { type: "conversation-feedback", sessionId: "session", kind: "submission", extra: true },
  ]) {
    expect(() => validateConversationEvent(event)).toThrow();
  }
});
