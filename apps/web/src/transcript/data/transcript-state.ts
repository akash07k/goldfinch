import type { ConversationEvent, ConversationState } from "contracts";

type Session = NonNullable<ConversationState["session"]>;
export type ToolOutcome = "running" | "success" | "error";
export type TranscriptState = Pick<Session, "sessionId" | "entries" | "streaming"> & {
  thinkingIndex?: number;
  tools?: ReadonlyMap<string, ToolOutcome>;
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid streamed conversation: expected an object.");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Invalid streamed conversation: expected text.");
  }
  return value;
}

function applyUpdate(message: unknown, wire: Record<string, unknown>): unknown {
  const update = object(wire.assistantMessageEvent);
  const type = text(update.type);
  if (type === "start") return message;
  if (type === "done") return object(update.message);
  if (type === "error") return object(update.error);

  const source = object(message);
  if (!Array.isArray(source.content) || !Number.isInteger(update.contentIndex)) {
    throw new Error("Invalid streamed conversation: missing content index.");
  }
  const index = Number(update.contentIndex);
  const content: unknown[] = [...source.content];
  if (index < 0 || index > content.length) {
    throw new Error("Invalid streamed conversation: content index is out of range.");
  }
  if (type === "text_start" || type === "thinking_start" || type === "toolcall_start") {
    const block = object(wire.contentBlock);
    if (index !== content.length) {
      throw new Error("Invalid streamed conversation: content block already exists.");
    }
    const expected = type === "toolcall_start" ? "toolCall" : type.slice(0, -6);
    if (block.type !== expected) {
      throw new Error("Invalid streamed conversation: content block type mismatch.");
    }
    content.push(block);
  } else {
    const block = object(content[index]);
    if (type === "text_delta" || type === "thinking_delta") {
      const property = type === "text_delta" ? "text" : "thinking";
      if (block.type !== (property === "text" ? "text" : "thinking")) {
        throw new Error("Invalid streamed conversation: content block type mismatch.");
      }
      content[index] = { ...block, [property]: text(block[property]) + text(update.delta) };
    } else if (type === "text_end" || type === "thinking_end") {
      const property = type === "text_end" ? "text" : "thinking";
      if (block.type !== property) {
        throw new Error("Invalid streamed conversation: content block type mismatch.");
      }
      content[index] = { ...block, [property]: text(update.content) };
    } else if (type === "toolcall_end") {
      if (block.type !== "toolCall") {
        throw new Error("Invalid streamed conversation: content block type mismatch.");
      }
      const toolCall = object(update.toolCall);
      if (toolCall.type !== "toolCall") {
        throw new Error("Invalid streamed conversation: invalid completed tool call.");
      }
      content[index] = toolCall;
    } else if (type === "toolcall_delta") {
      if (block.type !== "toolCall") {
        throw new Error("Invalid streamed conversation: content block type mismatch.");
      }
      text(update.delta);
    } else {
      throw new Error(`Invalid streamed conversation: unknown update ${type}.`);
    }
  }
  return { ...source, content };
}

export function isStreamDelta(event: ConversationEvent) {
  if (event.type !== "conversation-event" || event.event.type !== "message_update") return false;
  const { assistantMessageEvent: update } = event.event as {
    type: string;
    assistantMessageEvent?: { type?: unknown };
  };
  return typeof update?.type === "string" && update.type.endsWith("_delta");
}

export function updateTranscript(
  current: TranscriptState | null,
  incoming: ConversationEvent,
): TranscriptState | null {
  if (incoming.type === "conversation-state") {
    const session = incoming.session;
    return session
      ? {
          sessionId: session.sessionId,
          entries: session.entries,
          streaming: session.streaming,
          tools:
            !session.idle && current?.sessionId === session.sessionId ? current.tools : undefined,
          thinkingIndex:
            session.streaming &&
            current?.sessionId === session.sessionId &&
            current.streaming?.id === session.streaming.id
              ? current.thinkingIndex
              : undefined,
        }
      : null;
  }
  if (incoming.type !== "conversation-event" || incoming.sessionId !== current?.sessionId) {
    return current;
  }
  const { messageId } = incoming;
  const event = object(incoming.event);
  if (event.type === "tool_execution_start" || event.type === "tool_execution_end") {
    const id = text(event.toolCallId);
    if (!id) throw new Error("Invalid streamed conversation: missing tool call ID.");
    if (event.type === "tool_execution_end" && typeof event.isError !== "boolean") {
      throw new Error("Invalid streamed conversation: missing tool outcome.");
    }
    const tools = new Map(current.tools);
    tools.set(
      id,
      event.type === "tool_execution_start" ? "running" : event.isError ? "error" : "success",
    );
    return { ...current, tools };
  }
  if (event.type === "agent_start") return { ...current, tools: undefined };
  if (event.type === "agent_settled" && current.tools) {
    const tools = new Map([...current.tools].filter(([, outcome]) => outcome !== "running"));
    return { ...current, tools };
  }
  if (
    event.type !== "message_start" &&
    event.type !== "message_update" &&
    event.type !== "message_end"
  ) {
    return current;
  }
  if (!messageId) throw new Error("Invalid streamed conversation: missing message ID.");
  if (event.type === "message_start") {
    if (current.streaming) throw new Error("Invalid streamed conversation: overlapping messages.");
    return { ...current, streaming: { id: messageId, message: object(event.message) } };
  }
  if (current.streaming?.id !== messageId) {
    throw new Error("Invalid streamed conversation: unexpected message ID.");
  }
  if (event.type === "message_update") {
    const update = object(event.assistantMessageEvent);
    const thinkingIndex =
      update.type === "thinking_start" || update.type === "thinking_delta"
        ? Number(update.contentIndex)
        : update.type === "thinking_end" ||
            update.type === "text_start" ||
            update.type === "toolcall_start" ||
            update.type === "done" ||
            update.type === "error"
          ? undefined
          : current.thinkingIndex;
    return {
      ...current,
      streaming: { id: messageId, message: applyUpdate(current.streaming.message, event) },
      thinkingIndex,
    };
  }
  const message = object(event.message);
  const entry =
    message.role === "custom"
      ? { ...message, type: "custom_message" }
      : { type: "message", message };
  return {
    ...current,
    entries: [...current.entries.filter(({ id }) => id !== messageId), { id: messageId, entry }],
    streaming: undefined,
    thinkingIndex: undefined,
  };
}
