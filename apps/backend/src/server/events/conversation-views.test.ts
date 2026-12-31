import { expect, it } from "bun:test";
import type { ConversationEvent } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { createConversationViews } from "./conversation-views";

it("sends a correlated selected snapshot only to its active controller", () => {
  const conversation = createConversation(
    () => {},
    (error) => {
      throw error;
    },
  );
  const received: { name: string; data: string }[] = [];
  const other: { name: string; data: string }[] = [];
  const subscriber = {
    controller: "first",
    discovery: false,
    enqueue: (event: { name: string; data: string }) => received.push(event),
    finishWith: () => {},
    stop: () => {},
    finished: Promise.resolve(),
  };
  const views = createConversationViews(
    conversation,
    new Set([
      subscriber,
      { ...subscriber, controller: "second", enqueue: (event) => other.push(event) },
    ]),
    (controller) => controller !== "expired",
  );
  views.select("first", "not-retained", "switch");
  expect(received).toHaveLength(1);
  expect(JSON.parse(received[0]!.data)).toEqual({
    type: "conversation-state",
    session: null,
    selectionId: "switch",
  });
  expect(other).toEqual([]);
  views.select("expired", "not-retained", "expired-switch");
  expect(views.has("expired")).toBe(false);
});

it("keeps background requests visible when no conversation is selected", () => {
  const base = createConversation(
    () => {},
    () => {},
  );
  const state = {
    type: "conversation-state" as const,
    session: null,
    background: [
      {
        sessionId: "retained",
        cwd: "project",
        status: "ready" as const,
        idle: false,
        waiting: true,
        inputs: [
          {
            sessionId: "retained",
            id: "input",
            method: "confirm" as const,
            title: "Confirm",
            message: "?",
          },
        ],
        questions: [
          {
            sessionId: "retained",
            id: "question",
            toolCallId: "tool",
            method: "question-form" as const,
            form: { message: "Choose", requestedSchema: { fieldOrder: [], properties: {} } },
          },
        ],
        diagnostics: [],
      },
    ],
  };
  const conversation = {
    ...base,
    snapshot: (id?: string | null) => (id === null ? state : base.snapshot(id)),
  };
  const views = createConversationViews(conversation, new Set());
  const subscriber = {
    controller: "frontend",
    discovery: false,
    enqueue: () => {},
    finishWith: () => {},
    stop: () => {},
    finished: Promise.resolve(),
  };
  expect(views.snapshot(subscriber)).toEqual(state);
  expect(views.project(subscriber, { type: "conversation-state", session: null })).toEqual(state);
});

it("projects a known background interruption without private tool results", () => {
  const conversation = createConversation(
    () => {},
    (error) => {
      throw error;
    },
  );
  const views = createConversationViews(conversation, new Set());
  const subscriber = {
    controller: "frontend",
    discovery: false,
    enqueue: () => {},
    finishWith: () => {},
    stop: () => {},
    finished: Promise.resolve(),
  };
  views.select("frontend", "selected");
  const event = {
    type: "conversation-event" as const,
    sessionId: "other",
    event: {
      type: "tool_execution_end",
      toolName: "ask_user",
      isError: false,
      interrupted: true,
      result: "private",
    },
  };
  const expected = {
    type: "conversation-event" as const,
    sessionId: event.sessionId,
    event: { type: "tool_execution_end", toolName: "ask_user", isError: false, interrupted: true },
  };
  expect(views.project(subscriber, event)).toEqual(expected);
});

it("only sends context usage to a frontend viewing that session", () => {
  const views = createConversationViews(
    createConversation(
      () => {},
      () => {},
    ),
    new Set(),
  );
  const subscriber = {
    controller: "frontend",
    discovery: false,
    enqueue: () => {},
    finishWith: () => {},
    stop: () => {},
    finished: Promise.resolve(),
  };
  views.select("frontend", "selected");
  const update = {
    type: "conversation-context-usage" as const,
    sessionId: "selected",
    contextUsage: { tokens: 123, contextWindow: 1000, percent: 12.3 },
  };
  expect(views.project(subscriber, update)).toEqual(update);
  expect(views.project(subscriber, { ...update, sessionId: "other" })).toBeUndefined();
});

it("reuses a matching retained session snapshot without rebuilding its history", () => {
  const base = createConversation(
    () => {},
    () => {},
  );
  const conversation = {
    ...base,
    hasRetained: (id: string) => id === "selected",
    snapshot: () => {
      throw new Error("Unnecessary transcript snapshot");
    },
  };
  const views = createConversationViews(conversation, new Set());
  const subscriber = {
    controller: "frontend",
    discovery: false,
    enqueue: () => {},
    finishWith: () => {},
    stop: () => {},
    finished: Promise.resolve(),
  };
  views.select("frontend", "selected");
  const event: ConversationEvent = {
    type: "conversation-state",
    session: {
      sessionId: "selected",
      cwd: "C:\\project",
      status: "ready",
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    },
  };
  expect(views.project(subscriber, event)).toBe(event);
});
