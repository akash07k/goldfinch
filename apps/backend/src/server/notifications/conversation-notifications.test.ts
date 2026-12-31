import { expect, it } from "bun:test";
import {
  validatePendingNotifications,
  type ConversationState,
  type NotificationDraft,
} from "contracts";
import {
  createConversationNotifications,
  pendingNotifications,
} from "./conversation-notifications";

it("includes foreground and background question forms in pending notifications", () => {
  const question = {
    method: "question-form" as const,
    id: "question",
    sessionId: "background",
    toolCallId: "tool",
    form: { message: "Choose an option", requestedSchema: { fieldOrder: [], properties: {} } },
  };
  const state: ConversationState = {
    type: "conversation-state",
    session: {
      sessionId: "foreground",
      cwd: "foreground-directory",
      status: "ready",
      idle: false,
      inputs: [
        { sessionId: "foreground", id: "input", method: "confirm", title: "Confirm", message: "?" },
      ],
      questions: [{ ...question, id: "foreground-question", sessionId: "foreground" }],
      diagnostics: [],
      entries: [],
    },
    background: [
      {
        sessionId: "background",
        cwd: "background-directory",
        sessionFile: "background-file",
        status: "ready",
        idle: false,
        waiting: true,
        inputs: [],
        questions: [question],
        diagnostics: [],
      },
    ],
  };
  expect(validatePendingNotifications(pendingNotifications(state))).toEqual([
    {
      id: "input",
      sessionId: "foreground",
      title: "Confirm",
      method: "confirm",
      cwd: "foreground-directory",
    },
    {
      id: "foreground-question",
      sessionId: "foreground",
      title: "Choose an option",
      method: "question",
      cwd: "foreground-directory",
    },
    {
      id: "question",
      sessionId: "background",
      title: "Choose an option",
      method: "question",
      cwd: "background-directory",
      sessionFile: "background-file",
    },
  ]);
});

it("records backend inputs, outcomes, diagnostics, and notices once without client preferences", () => {
  const entries: NotificationDraft[] = [];
  const recorder = createConversationNotifications((entry) => entries.push(entry));
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    diagnostics: [],
    entries: [],
    name: "Sensitive prompt-derived name",
  };
  recorder.receive({ type: "conversation-state", session });
  const waiting: ConversationState = {
    type: "conversation-state",
    session: {
      ...session,
      inputs: [
        { sessionId: "session", id: "input", method: "confirm", title: "Test", message: "?" },
      ],
      diagnostics: [{ type: "warning", message: "A warning" }],
    },
  };
  recorder.receive(waiting);
  recorder.receive(waiting);
  const settled: ConversationState = {
    type: "conversation-state",
    session: {
      ...session,
      idle: true,
      responseOutcome: { id: "outcome", status: "finished" },
      diagnostics: [{ type: "warning", message: "A warning" }],
    },
  };
  recorder.receive(settled);
  recorder.receive(settled);
  // A reload can replace a diagnostic without changing the list length.
  recorder.receive({
    type: "conversation-state",
    session: { ...settled.session!, diagnostics: [{ type: "warning", message: "Replaced" }] },
  });
  recorder.receive({
    type: "conversation-notice",
    sessionId: "session",
    level: "info",
    message: 'Sign in to MCP server "test" in your browser:\nhttps://example.test/secret',
  });
  expect(entries.map((entry) => entry.kind)).toEqual([
    "input",
    "warning",
    "completion",
    "warning",
    "info",
  ]);
  expect(entries[0]?.message).toBe("Session session: Input requested.");
  expect(JSON.stringify(entries)).not.toContain("Sensitive prompt-derived name");
  expect(JSON.stringify(entries)).not.toContain("https://example.test/secret");
  expect(entries.at(-1)?.message).toContain("MCP sign-in is ready");

  // A warning sent as a notice and kept as a diagnostic is one history entry.
  entries.length = 0;
  const failed = "Automatic provider catalog refresh failed.";
  recorder.receive({
    type: "conversation-notice",
    sessionId: "session",
    level: "warning",
    message: failed,
  });
  recorder.receive({
    type: "conversation-state",
    session: { ...settled.session!, diagnostics: [{ type: "warning", message: failed }] },
  });
  expect(entries.map((entry) => entry.message)).toEqual([failed]);
});
