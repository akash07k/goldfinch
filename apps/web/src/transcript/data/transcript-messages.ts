import type { ToolOutcome, TranscriptState } from "./transcript-state";
import { assistantRequest, type AssistantRequest } from "./assistant-usage";

export type TextPart = {
  id: string;
  type: "text" | "thinking";
  text: string;
  extension?: boolean;
  streaming: boolean;
};
export type ToolPart = {
  id: string;
  type: "tool";
  callId: string;
  name: string;
  arguments: unknown;
  outcome: "unknown" | ToolOutcome;
  result?: string;
};
export type ShellPart = {
  id: string;
  type: "shell";
  command: string;
  output: string;
  exitCode?: number;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  fullOutputError?: string;
  excludeFromContext: boolean;
};
export type TranscriptPart = TextPart | ToolPart | ShellPart;
export type TranscriptSegment = {
  id: string;
  sourceId: string;
  extension: boolean;
  parts: (TextPart | ToolPart)[];
};
export type TranscriptMessage = {
  id: string;
  role: "user" | "assistant" | "shell";
  timestamp?: number;
  requests?: AssistantRequest[];
  parts: TranscriptPart[];
  segments?: TranscriptSegment[];
};

export function shellTruncationNotice(part: ShellPart) {
  if (!part.truncated) return "";
  return [
    "Output truncated.",
    part.fullOutputPath ? `Full output: ${part.fullOutputPath}` : "",
    part.fullOutputError ? `Cannot save full output: ${part.fullOutputError}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function segment(message: TranscriptMessage, sourceId: string) {
  const segments = (message.segments ??= []);
  const previous = segments.at(-1);
  if (previous?.sourceId === sourceId) return previous;
  const next: TranscriptSegment = {
    id: `${sourceId}:response:1`,
    sourceId,
    extension: false,
    parts: [],
  };
  segments.push(next);
  return next;
}

function addPart(message: TranscriptMessage, sourceId: string, part: TextPart | ToolPart) {
  message.parts.push(part);
  const response = segment(message, sourceId);
  response.parts.push(part);
  response.extension ||= part.type === "text" && part.extension === true;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid conversation history: expected an object.");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid conversation history: expected text.");
  return value;
}

function timestamp(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime())
    ? value
    : undefined;
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) throw new Error("Invalid conversation history: expected content.");
  return value
    .map((item) => {
      const block = object(item);
      if (block.type === "text") return text(block.text);
      if (block.type === "image") return "[Image]";
      throw new Error("Invalid conversation history: unsupported content.");
    })
    .join("\n");
}

function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) =>
      same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

// Keeping the identity of unchanged messages lets their rows skip rendering.
export function keepUnchanged(
  previous: TranscriptMessage[],
  next: TranscriptMessage[],
): TranscriptMessage[] {
  const known = new Map(previous.map((message) => [message.id, message]));
  return next.map((message) => {
    const old = known.get(message.id);
    return old && same(old, message) ? old : message;
  });
}

export function transcriptMessages(state: TranscriptState): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  const calls = new Map<string, ToolPart>();
  const assistantSeen = new WeakSet<TranscriptMessage>();
  const live = state.streaming;
  const liveCustom =
    live?.message &&
    typeof live.message === "object" &&
    "role" in live.message &&
    live.message.role === "custom";
  let liveIncluded = false;
  const items = state.entries.map(({ id, entry }) => {
    const value = object(entry);
    if (live && liveCustom && value.type === "custom_message" && id === live.id) {
      liveIncluded = true;
      return { id, message: live.message, streaming: true };
    }
    const message =
      value.type === "message"
        ? value.message
        : value.type === "custom_message"
          ? { ...value, role: "custom" }
          : undefined;
    return { id, message, streaming: false };
  });
  if (live && !liveIncluded) items.push({ ...live, streaming: true });

  function assistant(id: string) {
    const last = messages.at(-1);
    if (last?.role === "assistant") return last;
    const message: TranscriptMessage = { id, role: "assistant", parts: [] };
    messages.push(message);
    return message;
  }

  for (const item of items) {
    if (item.message === undefined) continue;
    const message = object(item.message);
    if (message.role === "user") {
      calls.clear();
      const time = timestamp(message.timestamp);
      messages.push({
        id: item.id,
        role: "user",
        ...(time === undefined ? {} : { timestamp: time }),
        parts: [
          {
            id: `${item.id}:0`,
            type: "text",
            text: contentText(message.content),
            streaming: item.streaming,
          },
        ],
      });
    } else if (message.role === "bashExecution") {
      calls.clear();
      const time = timestamp(message.timestamp);
      if (typeof message.cancelled !== "boolean" || typeof message.truncated !== "boolean")
        throw new Error("Invalid conversation history: missing shell outcome.");
      if (message.exitCode !== undefined && typeof message.exitCode !== "number")
        throw new Error("Invalid conversation history: invalid shell exit code.");
      messages.push({
        id: item.id,
        role: "shell",
        ...(time === undefined ? {} : { timestamp: time }),
        parts: [
          {
            id: `${item.id}:0`,
            type: "shell",
            command: text(message.command),
            output: text(message.output),
            ...(message.exitCode === undefined ? {} : { exitCode: message.exitCode }),
            cancelled: message.cancelled,
            truncated: message.truncated,
            ...(typeof message.fullOutputPath === "string"
              ? { fullOutputPath: message.fullOutputPath }
              : {}),
            ...(typeof message.fullOutputError === "string"
              ? { fullOutputError: message.fullOutputError }
              : {}),
            excludeFromContext: message.excludeFromContext === true,
          },
        ],
      });
    } else if (message.role === "assistant") {
      if (!Array.isArray(message.content))
        throw new Error("Invalid conversation history: expected assistant content.");
      const current = assistant(item.id);
      segment(current, item.id);
      (current.requests ??= []).push(assistantRequest(message, item.streaming));
      if (!assistantSeen.has(current)) {
        const time = timestamp(message.timestamp);
        if (time !== undefined) current.timestamp = time;
        assistantSeen.add(current);
      }
      message.content.forEach((value, index) => {
        const block = object(value);
        const id = `${item.id}:${index}`;
        if (block.type === "text" || block.type === "thinking") {
          addPart(current, item.id, {
            id,
            type: block.type,
            text: text(block.type === "text" ? block.text : block.thinking),
            streaming:
              item.streaming && (block.type !== "thinking" || state.thinkingIndex === index),
          });
        } else if (block.type === "toolCall") {
          const call: ToolPart = {
            id,
            type: "tool",
            callId: text(block.id),
            name: text(block.name),
            arguments: block.arguments,
            outcome: state.tools?.get(text(block.id)) ?? "unknown",
          };
          calls.set(call.callId, call);
          addPart(current, item.id, call);
        } else {
          throw new Error("Invalid conversation history: unsupported assistant content.");
        }
      });
      const error = typeof message.errorMessage === "string" ? message.errorMessage : "";
      if (message.stopReason === "error" || error) {
        addPart(current, item.id, {
          id: `${item.id}:error`,
          type: "text",
          text:
            message.stopReason === "error"
              ? `Response attempt failed${error ? `: ${error}` : "."}`
              : error,
          streaming: false,
        });
      }
    } else if (message.role === "custom" && message.display === true) {
      addPart(assistant(item.id), item.id, {
        id: `${item.id}:0`,
        type: "text",
        text: contentText(message.content),
        extension: true,
        streaming: item.streaming,
      });
    } else if (message.role === "toolResult") {
      const callId = text(message.toolCallId);
      let call = calls.get(callId);
      if (!call) {
        call = {
          id: item.id,
          type: "tool",
          callId,
          name: text(message.toolName),
          arguments: undefined,
          outcome: "unknown",
        };
        addPart(assistant(item.id), item.id, call);
        calls.set(callId, call);
      }
      if (typeof message.isError !== "boolean")
        throw new Error("Invalid conversation history: missing tool outcome.");
      call.outcome = message.isError ? "error" : "success";
      call.result = contentText(message.content);
    }
  }
  return messages;
}
