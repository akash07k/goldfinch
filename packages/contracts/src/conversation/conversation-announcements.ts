import { Type, type Static } from "typebox";
import type { ConversationEvent } from "./conversation.js";
import { resolveFeedbackSettings, type FeedbackSettings } from "../settings/settings.js";

type Diagnostic = { type: string; message: string };

type SeenSession = {
  name?: string;
  inputs: Set<string>;
  diagnostics: Diagnostic[];
  outcomeId?: string;
  reconnecting: boolean;
  observedSettlement: boolean;
};

// Counts occurrences because a reload can replace entries without changing the list length.
export function addedDiagnostics<T extends Diagnostic>(
  previous: readonly Diagnostic[],
  current: readonly T[],
) {
  const remaining = new Map<string, number>();
  const key = ({ type, message }: Diagnostic) => `${type}\n${message}`;
  for (const item of previous) remaining.set(key(item), (remaining.get(key(item)) ?? 0) + 1);
  return current.filter((item) => {
    const left = remaining.get(key(item)) ?? 0;
    remaining.set(key(item), left - 1);
    return left <= 0;
  });
}

export const classifiedConversationFeedbackSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("input"),
      Type.Literal("error"),
      Type.Literal("completion"),
      Type.Literal("stopped"),
      Type.Literal("thinking"),
      Type.Literal("tool-start"),
      Type.Literal("tool-finish"),
      Type.Literal("tool-interrupted"),
      Type.Literal("submission"),
      Type.Literal("queue"),
    ]),
    sessionId: Type.String({ minLength: 1 }),
    sessionLabel: Type.Optional(Type.String({ minLength: 1 })),
    message: Type.String({ minLength: 1 }),
    foregroundMessage: Type.Optional(Type.String({ minLength: 1 })),
    completion: Type.Boolean(),
    speech: Type.Boolean(),
    sound: Type.Boolean(),
    soundOrder: Type.Union([Type.Literal("sound-first"), Type.Literal("simultaneous")]),
    soundTheme: Type.String(),
  },
  { additionalProperties: false },
);
export const classifiedProviderFeedbackSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("error"), Type.Literal("completion")]),
    operationId: Type.String({ minLength: 1 }),
    message: Type.String({ minLength: 1 }),
    completion: Type.Boolean(),
    speech: Type.Boolean(),
    sound: Type.Boolean(),
    soundOrder: Type.Union([Type.Literal("sound-first"), Type.Literal("simultaneous")]),
    soundTheme: Type.String(),
  },
  { additionalProperties: false },
);
export const classifiedFeedbackSchema = Type.Union([
  classifiedConversationFeedbackSchema,
  classifiedProviderFeedbackSchema,
]);
export type ClassifiedConversationFeedback = Static<typeof classifiedConversationFeedbackSchema>;
export type ClassifiedFeedback = Static<typeof classifiedFeedbackSchema>;
export type ConversationFeedbackKind = ClassifiedConversationFeedback["kind"];

export function sessionPrefix(label: string) {
  return label === "Unavailable session" ? `${label}: ` : `Session ${label}: `;
}

export function createConversationAnnouncements(
  announce: (message: string, completion?: boolean, foregroundMessage?: string) => void,
  options?: {
    onCompletion?: (message: string) => void;
    onFeedback?: (event: ClassifiedConversationFeedback, sessionLabel: string) => void;
    sessionLabel?: (sessionId: string, name: string | undefined) => string;
  },
) {
  const seen = new Map<string, SeenSession>();
  let currentSessions = new Set<string>();
  let selectedSessionId: string | undefined;
  let feedback = resolveFeedbackSettings();
  function label(sessionId: string, item: SeenSession | undefined) {
    return (
      options?.sessionLabel?.(sessionId, item?.name) ||
      item?.name?.trim() ||
      (item ? "Untitled session" : "Unavailable session")
    );
  }
  function emit(
    kind: ConversationFeedbackKind,
    sessionId: string,
    message: string,
    completion = false,
    foregroundMessage?: string,
  ) {
    const preference =
      feedback.events[
        kind === "tool-start" || kind === "tool-finish"
          ? "tools"
          : kind === "tool-interrupted"
            ? "toolInterrupted"
            : kind === "stopped"
              ? "completion"
              : kind
      ];
    options?.onFeedback?.(
      {
        kind,
        sessionId,
        message,
        ...(foregroundMessage && { foregroundMessage }),
        completion,
        ...preference,
        soundOrder: feedback.soundOrder,
        soundTheme: feedback.soundTheme,
      },
      label(sessionId, currentSessions.has(sessionId) ? seen.get(sessionId) : undefined),
    );
    if (completion) options?.onCompletion?.(message);
    if (preference.speech) {
      if (foregroundMessage) announce(message, completion, foregroundMessage);
      else if (completion) announce(message, true);
      else announce(message);
    }
  }
  return {
    setFeedback(this: void, settings?: FeedbackSettings) {
      feedback = resolveFeedbackSettings(settings);
    },
    disconnect(this: void) {
      selectedSessionId = undefined;
      for (const item of seen.values()) {
        item.reconnecting = true;
        item.observedSettlement = false;
      }
    },
    receive(this: void, event: ConversationEvent) {
      if (event.type === "conversation-feedback") {
        if (event.sessionId === selectedSessionId) {
          if (event.kind === "submission")
            emit("submission", event.sessionId, "Message submitted.");
          else
            emit(
              "queue",
              event.sessionId,
              event.kind === "steering-queued" ? "Steering message queued." : "Follow-up queued.",
            );
        }
        return;
      }
      if (event.type !== "conversation-state") {
        if (event.type === "conversation-event") {
          const item = seen.get(event.sessionId);
          if (item && event.event.type === "agent_start") item.observedSettlement = false;
          if (item && event.event.type === "agent_settled") item.observedSettlement = true;
          const selected = event.sessionId === selectedSessionId;
          const update =
            "assistantMessageEvent" in event.event ? event.event.assistantMessageEvent : undefined;
          if (
            selected &&
            event.event.type === "message_update" &&
            typeof update === "object" &&
            update !== null &&
            "type" in update &&
            update.type === "thinking_start"
          ) {
            emit("thinking", event.sessionId, "Thinking started.");
          }
          const name =
            "toolName" in event.event &&
            typeof event.event.toolName === "string" &&
            event.event.toolName.trim()
              ? ` ${event.event.toolName.trim()}`
              : "";
          if (event.event.type === "tool_execution_start" && selected) {
            emit("tool-start", event.sessionId, `Tool${name} started.`);
          }
          if (event.event.type === "tool_execution_end" && "isError" in event.event) {
            if (event.event.isError === true) {
              emit(
                "error",
                event.sessionId,
                `${sessionPrefix(label(event.sessionId, currentSessions.has(event.sessionId) ? item : undefined))}Tool${name} ended with an error or was interrupted.`,
              );
            } else if (
              event.event.isError === false &&
              "interrupted" in event.event &&
              event.event.interrupted === true
            ) {
              emit(
                "tool-interrupted",
                event.sessionId,
                `${sessionPrefix(label(event.sessionId, currentSessions.has(event.sessionId) ? item : undefined))}Tool${name} interrupted.`,
              );
            } else if (selected && event.event.isError === false) {
              emit("tool-finish", event.sessionId, `Tool${name} finished.`);
            }
          }
        }
        return;
      }
      const selected = event.session?.sessionId;
      selectedSessionId = selected;
      const sessions = [...(event.session ? [event.session] : []), ...(event.background ?? [])];
      currentSessions = new Set(sessions.map((session) => session.sessionId));
      for (const session of sessions) {
        const foreground = session.sessionId === selected;
        let item = seen.get(session.sessionId);
        if (!item) {
          item = {
            inputs: new Set(),
            diagnostics: [],
            outcomeId: session.responseOutcome?.id,
            reconnecting: false,
            observedSettlement: false,
          };
          seen.set(session.sessionId, item);
        }
        item.name = session.name;
        const prefix = `Session ${label(session.sessionId, item)}: `;
        for (const input of [...session.inputs, ...(session.questions ?? [])]) {
          if (!item.inputs.has(input.id)) {
            item.inputs.add(input.id);
            emit("input", session.sessionId, `${prefix}Input requested.`);
          }
        }
        for (const diagnostic of addedDiagnostics(item.diagnostics, session.diagnostics)) {
          if (diagnostic.type === "error")
            emit("error", session.sessionId, `${prefix}${diagnostic.message}`);
        }
        item.diagnostics = [...session.diagnostics];
        if (session.idle) {
          const outcome = session.responseOutcome;
          if (outcome && outcome.id !== item.outcomeId) {
            if (!item.reconnecting || item.observedSettlement || outcome.status === "failed") {
              emit(
                outcome.status === "failed"
                  ? "error"
                  : outcome.status === "stopped"
                    ? "stopped"
                    : "completion",
                session.sessionId,
                `${prefix}Response ${outcome.status}.`,
                foreground,
                outcome.status !== "failed" ? `Response ${outcome.status}.` : undefined,
              );
            }
            item.outcomeId = outcome.id;
          }
          item.reconnecting = false;
          item.observedSettlement = false;
        }
      }
    },
  };
}
