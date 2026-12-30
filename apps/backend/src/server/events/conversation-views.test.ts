import { expect, it } from "bun:test";
import type { ConversationEvent } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { createConversationViews } from "./conversation-views";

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
