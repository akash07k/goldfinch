import { randomUUID } from "node:crypto";
import type {
  AgentSession,
  AgentSessionEvent,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { transcriptPage, transcriptPageAfter } from "./transcript-page";

type TranscriptSession = {
  sessionManager: Pick<
    SessionManager,
    "getBranch" | "getSessionId" | "getLeafId" | "getLeafEntry" | "getEntry"
  >;
  subscribe: AgentSession["subscribe"];
};

type StreamingMessage = NonNullable<AgentSession["state"]["streamingMessage"]>;
type AssistantMessage = Extract<StreamingMessage, { role: "assistant" }>;
type AssistantUpdate = Extract<
  AgentSessionEvent,
  { type: "message_update" }
>["assistantMessageEvent"];

// Pi's partial block may already hold text that later deltas repeat.
function startedBlock(partial: AssistantMessage, index: number) {
  const block = partial.content[index];
  if (block?.type === "text") return { ...block, text: "" };
  // A redacted block gets no deltas, so its placeholder stays.
  if (block?.type === "thinking" && !block.redacted) return { ...block, thinking: "" };
  return block && { ...block };
}

// Applies a published update as the web does. Pi's own partial message can be further ahead.
function applyUpdate(current: AssistantMessage["content"], update: AssistantUpdate) {
  if (!("contentIndex" in update)) return current;
  const content = [...current];
  const index = update.contentIndex;
  const block = content[index];
  if (
    update.type === "text_start" ||
    update.type === "thinking_start" ||
    update.type === "toolcall_start"
  ) {
    const started = startedBlock(update.partial, index);
    if (started) content[index] = started;
  } else if (update.type === "toolcall_end") content[index] = update.toolCall;
  else if (block?.type === "text") {
    if (update.type === "text_delta")
      content[index] = { ...block, text: block.text + update.delta };
    if (update.type === "text_end") content[index] = { ...block, text: update.content };
  } else if (block?.type === "thinking") {
    if (update.type === "thinking_delta")
      content[index] = { ...block, thinking: block.thinking + update.delta };
    if (update.type === "thinking_end") content[index] = { ...block, thinking: update.content };
  }
  return content;
}

function wireEvent(event: AgentSessionEvent, reportError: (error: Error) => void) {
  if (event.type === "agent_end") return { type: event.type, willRetry: event.willRetry };
  // Content arrives with the block events. Pi's partial message may already hold some of them.
  if (event.type === "message_start" && event.message.role === "assistant")
    return { type: event.type, message: { ...event.message, content: [] } };
  if (event.type !== "message_update") return event;
  const update = event.assistantMessageEvent;
  if (!("partial" in update)) return { type: event.type, assistantMessageEvent: update };
  const { partial, ...delta } = update;
  const isStart =
    update.type === "text_start" ||
    update.type === "thinking_start" ||
    update.type === "toolcall_start";
  const contentBlock = isStart ? startedBlock(partial, update.contentIndex) : undefined;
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
  // The streaming message as of the last published event, not Pi's newer state.
  let streaming: StreamingMessage | undefined;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "bash_execution_update") return;
    if (event.type === "message_start") {
      liveId = `live:${randomUUID()}`;
      livePersisted = false;
      // Pi persists non-turn custom messages before emitting their start/end events.
      const entry =
        event.message.role === "custom" ? session.sessionManager.getLeafEntry() : undefined;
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
    const previousId = event.type === "message_end" ? session.sessionManager.getLeafId() : null;
    const published = wireEvent(event, reportError);
    if (published.type === "message_start") streaming = { ...published.message };
    else if (event.type === "message_update" && streaming?.role === "assistant")
      streaming = {
        ...streaming,
        content: applyUpdate(streaming.content, event.assistantMessageEvent),
      };
    else if (event.type === "message_end") streaming = undefined;
    publish({ sessionId, messageId, event: published });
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
      let current = session.sessionManager.getLeafEntry();
      let persisted: typeof current;
      while (current && current.id !== previousId) {
        if (
          !aliases.has(current.id) &&
          ((current.type === "message" && current.message === message) ||
            (current.type === "custom_message" &&
              message.role === "custom" &&
              current.customType === message.customType &&
              current.content === message.content))
        )
          persisted = current;
        current = current.parentId ? session.sessionManager.getEntry(current.parentId) : undefined;
      }
      if ((previousId && !current) || !persisted) {
        reportError(new Error("Pi did not persist the completed message."));
        return;
      }
      aliases.set(persisted.id, messageId);
    });
  });
  return {
    streaming() {
      return liveId && streaming ? { id: liveId, message: streaming } : undefined;
    },
    page(options: { limit: number; anchor?: string; end?: string }) {
      const page = transcriptPage(session.sessionManager, options);
      return {
        ...page,
        entries: page.entries.map((entry) => ({ id: aliases.get(entry.id) ?? entry.id, entry })),
      };
    },
    pageAfter(options: { limit: number; anchor: string; end: string }) {
      const page = transcriptPageAfter(session.sessionManager, options);
      return {
        ...page,
        entries: page.entries.map((entry) => ({ id: aliases.get(entry.id) ?? entry.id, entry })),
      };
    },
    snapshot() {
      return {
        sessionId,
        entries: session.sessionManager.getBranch().map((entry) => ({
          id: aliases.get(entry.id) ?? entry.id,
          entry,
        })),
        streaming: liveId && streaming ? { id: liveId, message: streaming } : undefined,
      };
    },
    close: unsubscribe,
  };
}
