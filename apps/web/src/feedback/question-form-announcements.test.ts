import { createConversationAnnouncements, type ConversationEvent } from "contracts";
import { expect, it, vi } from "vite-plus/test";

it("announces each pending question form once", () => {
  const notify = vi.fn();
  const { receive } = createConversationAnnouncements(notify);
  const event: ConversationEvent = {
    type: "conversation-state",
    session: {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      inputs: [],
      diagnostics: [],
      entries: [],
      questions: [
        {
          method: "question-form",
          sessionId: "session",
          id: "request",
          toolCallId: "tool",
          form: { message: "Choose", requestedSchema: { fieldOrder: [], properties: {} } },
        },
      ],
    },
  };
  receive(event);
  receive(event);
  expect(notify).toHaveBeenCalledExactlyOnceWith("Session Untitled session: Input requested.");
});
