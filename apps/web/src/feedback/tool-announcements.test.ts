import { expect, it, vi } from "vite-plus/test";
import { createConversationAnnouncements } from "contracts";

const session = {
  sessionId: "session",
  cwd: "C:\\project",
  status: "ready" as const,
  idle: false,
  inputs: [],
  diagnostics: [],
  entries: [],
};

it("defaults tool boundaries to sound only and retains explicit speech preferences", () => {
  const notify = vi.fn();
  const onFeedback = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify, { onFeedback });
  receive({ type: "conversation-state", session });
  const start = {
    type: "conversation-event" as const,
    sessionId: "session",
    event: { type: "tool_execution_start", toolName: "read" },
  };
  receive(start);
  expect(notify).not.toHaveBeenCalled();
  expect(onFeedback.mock.calls[0]?.[0]).toMatchObject({ speech: false, sound: true });
  setFeedback({ events: { tools: { speech: true, sound: false } } });
  receive(start);
  expect(notify).toHaveBeenCalledExactlyOnceWith("Tool read started.");
  expect(onFeedback.mock.calls[1]?.[0]).toMatchObject({ speech: true, sound: false });
});

it("reports a known interruption once with separate preferences for background sessions", () => {
  const notify = vi.fn();
  const onFeedback = vi.fn();
  const { receive, setFeedback } = createConversationAnnouncements(notify, { onFeedback });
  setFeedback({ events: { toolInterrupted: { speech: true, sound: false } } });
  receive({
    type: "conversation-state",
    session,
    background: [
      {
        sessionId: "other",
        cwd: "C:\\other",
        name: "Other",
        status: "ready",
        idle: false,
        waiting: false,
        inputs: [],
        diagnostics: [],
      },
    ],
  });
  const interrupted = {
    type: "conversation-event",
    sessionId: "other",
    event: { type: "tool_execution_end", toolName: "ask_user", isError: false, interrupted: true },
  } as const;
  receive(interrupted);
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Other: Tool ask_user interrupted.");
  expect(onFeedback.mock.calls.map(([feedback]) => feedback)).toEqual([
    expect.objectContaining({ kind: "tool-interrupted", speech: true, sound: false }),
  ]);
  const error = {
    type: "conversation-event",
    sessionId: "other",
    event: { type: "tool_execution_end", toolName: "read", isError: true, interrupted: true },
  } as const;
  receive(error);
  expect(onFeedback.mock.calls[1]?.[0]).toMatchObject({ kind: "error" });
});
