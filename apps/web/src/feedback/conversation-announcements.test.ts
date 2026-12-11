import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ConversationEvent, ConversationState } from "contracts";
import { createConversationAnnouncements } from "contracts";
import { announceForeground } from "./foreground-announcement";

afterEach(() => vi.unstubAllGlobals());

function session(): NonNullable<ConversationState["session"]> {
  return {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
}

it("announces input, diagnostics and the settled outcome once", () => {
  const notify = vi.fn();
  const { receive } = createConversationAnnouncements(notify);
  const current = {
    ...session(),
    inputs: [
      {
        sessionId: "session",
        id: "input",
        method: "confirm" as const,
        title: "Question",
        message: "Proceed?",
      },
    ],
  };
  receive({ type: "conversation-state", session: current });
  receive({ type: "conversation-state", session: current });
  receive({ type: "conversation-event", sessionId: "session", event: { type: "agent_end" } });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Untitled session: Input requested.",
  ]);
  const idle: ConversationEvent = {
    type: "conversation-state",
    session: {
      ...current,
      idle: true,
      inputs: [],
      responseOutcome: { id: "outcome", status: "finished" },
    },
  };
  receive(idle);
  receive(idle);
  const failed: ConversationEvent = {
    ...idle,
    session: {
      ...idle.session!,
      diagnostics: [{ type: "error", message: "Extension failed" }],
    },
  };
  receive(failed);
  receive(failed);
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Untitled session: Input requested.",
    "Session Untitled session: Response finished.",
    "Session Untitled session: Extension failed",
  ]);
});

it("announces each pending question form once", () => {
  const notify = vi.fn();
  const { receive } = createConversationAnnouncements(notify);
  const event: ConversationEvent = {
    type: "conversation-state",
    session: {
      ...session(),
      questions: [
        {
          method: "question-form",
          sessionId: "session",
          id: "request",
          toolCallId: "tool",
          form: { message: "Choose", requestedSchema: { properties: {} } },
        },
      ],
    },
  };
  receive(event);
  receive(event);
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Untitled session: Input requested.");
});

it("uses a readable fallback for a tool failure from an unavailable session", () => {
  const notify = vi.fn();
  const { receive } = createConversationAnnouncements(notify);
  const event = { type: "tool_execution_end", toolName: "read", isError: true };
  receive({
    type: "conversation-event",
    sessionId: "private-id",
    event,
  });
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Unavailable session: Tool read failed.");
});

it("resolves current names and forgets the display name of a removed session", () => {
  const notify = vi.fn();
  const onFeedback = vi.fn();
  const announcements = createConversationAnnouncements(notify, { onFeedback });
  const failed = {
    type: "conversation-event" as const,
    sessionId: "session",
    event: { type: "tool_execution_end", toolName: "read", isError: true },
  };
  announcements.receive({ type: "conversation-state", session: { ...session(), name: "First" } });
  announcements.receive(failed);
  announcements.receive({ type: "conversation-state", session: { ...session(), name: "Renamed" } });
  announcements.receive(failed);
  announcements.receive({ type: "conversation-state", session: null });
  announcements.receive(failed);
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session First: Tool read failed.",
    "Session Renamed: Tool read failed.",
    "Session Unavailable session: Tool read failed.",
  ]);
  expect(onFeedback.mock.calls.map(([, label]) => label)).toEqual([
    "First",
    "Renamed",
    "Unavailable session",
  ]);
});

it("uses ariaNotify only while the document is visible and focused", () => {
  const notify = vi.fn();
  const fakeDocument = { visibilityState: "visible", hasFocus: () => true, ariaNotify: notify };
  vi.stubGlobal("document", fakeDocument);
  announceForeground("Response finished.");
  expect(notify).toHaveBeenCalledOnce();
  fakeDocument.hasFocus = () => false;
  announceForeground("Hidden from focus");
  fakeDocument.hasFocus = () => true;
  fakeDocument.visibilityState = "hidden";
  announceForeground("Hidden");
  expect(notify).toHaveBeenCalledOnce();
});

it.each(["finished", "failed", "stopped"] as const)(
  "announces a new %s outcome after the session becomes idle",
  (status) => {
    const notify = vi.fn();
    const { receive } = createConversationAnnouncements(notify);
    const current = session();
    receive({ type: "conversation-state", session: current });
    const outcome = { id: "outcome", status };
    receive({ type: "conversation-state", session: { ...current, responseOutcome: outcome } });
    expect(notify).not.toHaveBeenCalled();
    receive({
      type: "conversation-state",
      session: { ...current, idle: true, responseOutcome: outcome },
    });
    if (status === "failed")
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        `Session Untitled session: Response ${status}.`,
        true,
      );
    else
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        `Session Untitled session: Response ${status}.`,
        true,
        `Response ${status}.`,
      );
  },
);

it("classifies stopped responses separately using completion preferences and session scope", () => {
  const notify = vi.fn();
  const onFeedback = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify, { onFeedback });
  setFeedback({ events: { completion: { speech: false, sound: true } } });
  const current = session();
  const background = { ...session(), sessionId: "other", name: "Other", waiting: false };
  receive({ type: "conversation-state", session: current, background: [background] });
  receive({
    type: "conversation-state",
    session: {
      ...current,
      idle: true,
      responseOutcome: { id: "one", status: "stopped" },
    },
    background: [{ ...background, idle: true, responseOutcome: { id: "two", status: "stopped" } }],
  });
  expect(notify).not.toHaveBeenCalled();
  expect(onFeedback.mock.calls.map(([feedback]) => feedback)).toMatchObject([
    {
      kind: "stopped",
      sessionId: "session",
      completion: true,
      foregroundMessage: "Response stopped.",
      speech: false,
      sound: true,
    },
    { kind: "stopped", sessionId: "other", completion: false, speech: false, sound: true },
  ]);
  expect(onFeedback.mock.calls[1]?.[0]).toHaveProperty("foregroundMessage", "Response stopped.");
});

it("offers short wording for finished or stopped outcomes at delivery time", () => {
  const onFeedback = vi.fn();
  const { receive } = createConversationAnnouncements(() => {}, { onFeedback });
  const current = { ...session(), name: "Current" };
  const background = { ...session(), sessionId: "other", name: "Other", waiting: false };
  receive({ type: "conversation-state", session: current, background: [background] });
  receive({
    type: "conversation-state",
    session: { ...current, idle: true, responseOutcome: { id: "one", status: "finished" } },
    background: [{ ...background, idle: true, responseOutcome: { id: "two", status: "finished" } }],
  });
  expect(onFeedback.mock.calls.map(([feedback]) => feedback)).toMatchObject([
    {
      message: "Session Current: Response finished.",
      foregroundMessage: "Response finished.",
    },
    { message: "Session Other: Response finished." },
  ]);
  expect(onFeedback.mock.calls[1]?.[0]).toHaveProperty("foregroundMessage", "Response finished.");
  receive({
    type: "conversation-state",
    session: { ...current, idle: true, responseOutcome: { id: "three", status: "failed" } },
    background: [{ ...background, idle: true, responseOutcome: { id: "two", status: "finished" } }],
  });
  expect(onFeedback.mock.calls[2]?.[0]).toMatchObject({
    kind: "error",
    message: "Session Current: Response failed.",
  });
  expect(onFeedback.mock.calls[2]?.[0]).not.toHaveProperty("foregroundMessage");
});

it("announces a missed persistent failure once after reconnecting", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const current = session();
  receive({ type: "conversation-state", session: current });
  disconnect();
  const failed: ConversationEvent = {
    type: "conversation-state",
    session: { ...current, idle: true, responseOutcome: { id: "failure", status: "failed" } },
  };
  receive(failed);
  disconnect();
  receive(failed);
  expect(notify).toHaveBeenCalledExactlyOnceWith(
    "Session Untitled session: Response failed.",
    true,
  );
});

it("does not repeat a live failure or announce an existing failure on opening", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const current = session();
  const failed: ConversationEvent = {
    type: "conversation-state",
    session: { ...current, idle: true, responseOutcome: { id: "failure", status: "failed" } },
  };
  receive(failed);
  disconnect();
  receive(failed);
  expect(notify).not.toHaveBeenCalled();
  receive({ type: "conversation-state", session: current });
  const later: ConversationEvent = {
    ...failed,
    session: { ...failed.session!, responseOutcome: { id: "new", status: "failed" } },
  };
  receive(later);
  disconnect();
  receive(later);
  expect(notify).toHaveBeenCalledExactlyOnceWith(
    "Session Untitled session: Response failed.",
    true,
  );
});

it.each(["finished", "stopped"] as const)(
  "does not infer missed %s feedback on reconnect",
  (status) => {
    const notify = vi.fn();
    const { receive, disconnect } = createConversationAnnouncements(notify);
    const current = session();
    receive({ type: "conversation-state", session: current });
    disconnect();
    receive({ type: "conversation-state", session: current });
    receive({
      type: "conversation-state",
      session: { ...current, idle: true, responseOutcome: { id: "outcome", status } },
    });
    expect(notify).not.toHaveBeenCalled();
  },
);

it("announces settlement observed after reconnecting during work", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const current = session();
  receive({ type: "conversation-state", session: current });
  disconnect();
  receive({ type: "conversation-state", session: current });
  receive({ type: "conversation-event", sessionId: "session", event: { type: "agent_settled" } });
  receive({
    type: "conversation-state",
    session: { ...current, idle: true, responseOutcome: { id: "stop", status: "stopped" } },
  });
  expect(notify).toHaveBeenCalledExactlyOnceWith(
    "Session Untitled session: Response stopped.",
    true,
    "Response stopped.",
  );
});

it("ignores settlement events from a different session", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const current = session();
  receive({ type: "conversation-state", session: current });
  disconnect();
  receive({ type: "conversation-event", sessionId: "old", event: { type: "agent_settled" } });
  receive({
    type: "conversation-state",
    session: { ...current, idle: true, responseOutcome: { id: "stop", status: "stopped" } },
  });
  expect(notify).not.toHaveBeenCalled();
});

it("announces a missed diagnostic once after reconnecting", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const current = session();
  receive({ type: "conversation-state", session: current });
  disconnect();
  const failed: ConversationEvent = {
    type: "conversation-state",
    session: {
      ...current,
      idle: true,
      diagnostics: [{ type: "error", message: "Accepted prompt failed" }],
    },
  };
  receive(failed);
  receive(failed);
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Untitled session: Accepted prompt failed",
  ]);
});

it("announces each session's new errors once across selection and reconnect", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const first = session();
  const second = { ...session(), sessionId: "other" };
  const error = { type: "error" as const, message: "First error" };
  receive({ type: "conversation-state", session: { ...first, diagnostics: [error] } });
  receive({ type: "conversation-state", session: second });
  receive({ type: "conversation-state", session: { ...first, diagnostics: [error] } });
  disconnect();
  receive({
    type: "conversation-state",
    session: {
      ...first,
      diagnostics: [error, { type: "error", message: "Missed error" }],
    },
  });
  receive({ type: "conversation-state", session: second });
  receive({
    type: "conversation-state",
    session: {
      ...first,
      diagnostics: [error, { type: "error", message: "Missed error" }],
    },
  });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Untitled session: First error",
    "Session Untitled session: Missed error",
  ]);
});

it("announces background input, errors, and completion once without repeating them on selection", () => {
  const notify = vi.fn();
  const { receive, disconnect } = createConversationAnnouncements(notify);
  const first = session();
  const second = { ...session(), sessionId: "other", cwd: "C:\\other" };
  const background = {
    sessionId: first.sessionId,
    cwd: first.cwd,
    name: "First session",
    status: "ready" as const,
    idle: false,
    waiting: false,
    inputs: [],
    diagnostics: [],
  };
  receive({ type: "conversation-state", session: first });
  receive({ type: "conversation-state", session: second, background: [background] });
  const input = {
    sessionId: first.sessionId,
    id: "request",
    method: "confirm" as const,
    title: "Question",
    message: "Proceed?",
  };
  const waiting = { ...background, waiting: true, inputs: [input] };
  receive({ type: "conversation-state", session: second, background: [waiting] });
  receive({ type: "conversation-state", session: second, background: [waiting] });
  const failed = {
    ...waiting,
    diagnostics: [{ type: "error" as const, message: "Extension failed" }],
  };
  receive({ type: "conversation-state", session: second, background: [failed] });
  const completed = {
    ...failed,
    idle: true,
    waiting: false,
    inputs: [],
    responseOutcome: { id: "outcome", status: "finished" as const },
  };
  receive({
    type: "conversation-event",
    sessionId: first.sessionId,
    event: { type: "agent_settled" },
  });
  receive({ type: "conversation-state", session: second, background: [completed] });
  disconnect();
  receive({ type: "conversation-state", session: second, background: [completed] });
  receive({
    type: "conversation-state",
    session: {
      ...first,
      idle: true,
      diagnostics: completed.diagnostics,
      responseOutcome: completed.responseOutcome,
    },
  });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session First session: Input requested.",
    "Session First session: Extension failed",
    "Session First session: Response finished.",
  ]);
});

it("keeps hidden and unfocused errors silent and announces foreground errors once", () => {
  const notify = vi.fn();
  const fakeDocument = { visibilityState: "hidden", hasFocus: () => true, ariaNotify: notify };
  vi.stubGlobal("document", fakeDocument);
  const { receive, disconnect } = createConversationAnnouncements((message) =>
    announceForeground(message),
  );
  const current = session();
  const diagnostics: NonNullable<ConversationState["session"]>["diagnostics"] = [];
  receive({ type: "conversation-state", session: current });
  diagnostics.push({ type: "error", message: "Hidden error" });
  receive({ type: "conversation-state", session: { ...current, diagnostics: [...diagnostics] } });
  fakeDocument.visibilityState = "visible";
  fakeDocument.hasFocus = () => false;
  diagnostics.push({ type: "error", message: "Unfocused error" });
  receive({ type: "conversation-state", session: { ...current, diagnostics: [...diagnostics] } });
  fakeDocument.hasFocus = () => true;
  diagnostics.push({ type: "error", message: "Foreground error" });
  const state = {
    type: "conversation-state" as const,
    session: { ...current, diagnostics: [...diagnostics] },
  };
  receive(state);
  disconnect();
  receive(state);
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Untitled session: Foreground error");
});

it("applies event speech settings while retaining selected-session completion activity", () => {
  const notify = vi.fn();
  const activity = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify, {
    onCompletion: activity,
  });
  setFeedback({
    events: { input: { speech: false }, error: { speech: false }, completion: { speech: false } },
  });
  const current = { ...session(), name: "Named session" };
  receive({ type: "conversation-state", session: current });
  receive({
    type: "conversation-state",
    session: {
      ...current,
      idle: true,
      inputs: [
        {
          sessionId: "session",
          id: "request",
          method: "confirm",
          title: "Question",
          message: "Proceed?",
        },
      ],
      diagnostics: [{ type: "error", message: "Failed" }],
      responseOutcome: { id: "outcome", status: "finished" },
    },
  });
  expect(notify).not.toHaveBeenCalled();
  expect(activity).toHaveBeenCalledExactlyOnceWith("Session Named session: Response finished.");
  setFeedback({ events: { completion: { speech: false } } });
  receive({
    type: "conversation-state",
    session: {
      ...current,
      idle: true,
      diagnostics: [
        { type: "error", message: "Failed" },
        { type: "error", message: "New failure" },
      ],
      responseOutcome: { id: "failure", status: "failed" },
    },
  });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Session Named session: New failure",
    "Session Named session: Response failed.",
  ]);
});

it("reports selected thinking and tool boundaries and all-session tool failures", () => {
  const notify = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify);
  const first = session();
  const background = {
    sessionId: "other",
    name: "Other",
    cwd: "C:\\other",
    status: "ready" as const,
    idle: false,
    waiting: false,
    inputs: [],
    diagnostics: [],
  };
  receive({ type: "conversation-state", session: first, background: [background] });
  const event = (sessionId: string, value: Record<string, unknown> & { type: string }) =>
    receive({ type: "conversation-event", sessionId, event: value });
  event("other", { type: "message_update", assistantMessageEvent: { type: "thinking_start" } });
  event("session", { type: "message_update", assistantMessageEvent: { type: "thinking_start" } });
  event("other", { type: "tool_execution_start", toolName: "read" });
  event("session", { type: "tool_execution_start", toolName: "read" });
  event("session", { type: "tool_execution_end", toolName: "read", isError: false });
  event("other", { type: "tool_execution_end", toolName: "write", isError: true });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Thinking started.",
    "Tool read started.",
    "Tool read finished.",
    "Session Other: Tool write failed.",
  ]);
  setFeedback({ events: { thinking: { speech: false }, tools: { speech: false } } });
  event("session", { type: "message_update", assistantMessageEvent: { type: "thinking_start" } });
  event("session", { type: "tool_execution_start", toolName: "read" });
  event("session", { type: "tool_execution_end", toolName: "read", isError: true });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Thinking started.",
    "Tool read started.",
    "Tool read finished.",
    "Session Other: Tool write failed.",
    "Session Untitled session: Tool read failed.",
  ]);
});

it("classifies sound feedback independently of speech and distinguishes tool boundaries", () => {
  const notify = vi.fn();
  const onFeedback = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify, { onFeedback });
  setFeedback({
    events: { tools: { speech: false, sound: true }, error: { speech: false, sound: false } },
    soundOrder: "simultaneous",
    soundTheme: "Ocean",
  });
  receive({ type: "conversation-state", session: session() });
  const event = (value: Record<string, unknown> & { type: string }) =>
    receive({ type: "conversation-event", sessionId: "session", event: value });
  event({ type: "tool_execution_start", toolName: "read" });
  event({ type: "tool_execution_end", toolName: "read", isError: false });
  event({ type: "tool_execution_end", toolName: "read", isError: true });
  expect(notify).not.toHaveBeenCalled();
  expect(onFeedback.mock.calls.map(([feedback]) => feedback)).toEqual([
    {
      kind: "tool-start",
      sessionId: "session",
      message: "Tool read started.",
      completion: false,
      speech: false,
      sound: true,
      soundOrder: "simultaneous",
      soundTheme: "Ocean",
    },
    {
      kind: "tool-finish",
      sessionId: "session",
      message: "Tool read finished.",
      completion: false,
      speech: false,
      sound: true,
      soundOrder: "simultaneous",
      soundTheme: "Ocean",
    },
    {
      kind: "error",
      sessionId: "session",
      message: "Session Untitled session: Tool read failed.",
      completion: false,
      speech: false,
      sound: false,
      soundOrder: "simultaneous",
      soundTheme: "Ocean",
    },
  ]);
});

it("distinguishes selected submissions from queued messages and applies independent settings", () => {
  const notify = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify);
  receive({ type: "conversation-state", session: session() });
  receive({ type: "conversation-feedback", sessionId: "other", kind: "submission" });
  receive({ type: "conversation-feedback", sessionId: "session", kind: "submission" });
  receive({ type: "conversation-feedback", sessionId: "session", kind: "steering-queued" });
  expect(notify.mock.calls.map(([message]) => message)).toEqual(["Message submitted."]);
  setFeedback({ events: { submission: { speech: false }, queue: { speech: true } } });
  receive({ type: "conversation-feedback", sessionId: "session", kind: "submission" });
  receive({ type: "conversation-feedback", sessionId: "session", kind: "steering-queued" });
  receive({ type: "conversation-feedback", sessionId: "session", kind: "follow-up-queued" });
  expect(notify.mock.calls.map(([message]) => message)).toEqual([
    "Message submitted.",
    "Steering message queued.",
    "Follow-up queued.",
  ]);
});
