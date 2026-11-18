import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  AgentSessionEvent,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

type TranscriptSession = {
  sessionManager: Pick<SessionManager, "getBranch" | "getSessionId">;
  state: Pick<AgentSession["state"], "streamingMessage">;
  subscribe: AgentSession["subscribe"];
};

function wireEvent(event: AgentSessionEvent, reportError: (error: Error) => void) {
  if (event.type === "agent_end") return { type: event.type, willRetry: event.willRetry };
  if (event.type !== "message_update") return event;
  const update = event.assistantMessageEvent;
  if (!("partial" in update)) return { type: event.type, assistantMessageEvent: update };
  const { partial, ...delta } = update;
  const isStart =
    update.type === "text_start" ||
    update.type === "thinking_start" ||
    update.type === "toolcall_start";
  const contentBlock = isStart ? partial.content[update.contentIndex] : undefined;
  if (isStart && !contentBlock) reportError(new Error("Pi streamed a missing content block."));
  return {
    type: event.type,
    assistantMessageEvent: delta,
    ...(isStart ? { contentBlock } : {}),
  };
}

export function createTranscript(
  session: TranscriptSession,
  publish: (event: {
    sessionId: string;
    messageId?: string;
    event: ReturnType<typeof wireEvent>;
  }) => void,
  reportError: (error: Error) => void,
) {
  const aliases = new Map<string, string>();
  const existingCustomIds = new Set(
    session.sessionManager
      .getBranch()
      .filter((entry) => entry.type === "custom_message")
      .map((entry) => entry.id),
  );
  const sessionId = session.sessionManager.getSessionId();
  let liveId: string | undefined;
  let livePersisted = false;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "bash_execution_update") return;
    if (event.type === "message_start") {
      liveId = `live:${randomUUID()}`;
      livePersisted = false;
      // Pi persists non-turn custom messages before emitting their start/end events.
      const entry =
        event.message.role === "custom" ? session.sessionManager.getBranch().at(-1) : undefined;
      if (
        event.message.role === "custom" &&
        entry?.type === "custom_message" &&
        entry.customType === event.message.customType &&
        entry.content === event.message.content &&
        !existingCustomIds.has(entry.id) &&
        !aliases.has(entry.id)
      ) {
        aliases.set(entry.id, liveId);
        livePersisted = true;
      }
    }
    const messageId =
      event.type === "message_start" ||
      event.type === "message_update" ||
      event.type === "message_end"
        ? liveId
        : undefined;
    const previousId =
      event.type === "message_end" ? session.sessionManager.getBranch().at(-1)?.id : undefined;
    publish({ sessionId, messageId, event: wireEvent(event, reportError) });
    if (event.type !== "message_end") return;
    if (!messageId) {
      reportError(new Error("Pi completed a message without starting it."));
      return;
    }
    liveId = undefined;
    const message = event.message;
    if (!["user", "assistant", "toolResult", "system", "custom"].includes(message.role)) return;
    if (livePersisted) return;
    queueMicrotask(() => {
      // Turn messages are persisted after the end event; later entries may already exist.
      const branch = session.sessionManager.getBranch();
      const previousIndex = previousId ? branch.findIndex((entry) => entry.id === previousId) : -1;
      const entry = branch
        .slice(previousIndex + 1)
        .find(
          (entry) =>
            !aliases.has(entry.id) &&
            ((entry.type === "message" && entry.message === message) ||
              (entry.type === "custom_message" &&
                message.role === "custom" &&
                entry.customType === message.customType &&
                entry.content === message.content)),
        );
      if ((previousId && previousIndex === -1) || !entry) {
        reportError(new Error("Pi did not persist the completed message."));
        return;
      }
      aliases.set(entry.id, messageId);
    });
  });
  return {
    snapshot() {
      return {
        sessionId,
        entries: session.sessionManager.getBranch().map((entry) => ({
          id: aliases.get(entry.id) ?? entry.id,
          entry,
        })),
        streaming:
          liveId && session.state.streamingMessage
            ? { id: liveId, message: session.state.streamingMessage }
            : undefined,
      };
    },
    close: unsubscribe,
  };
}
