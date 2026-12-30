import { validateConversationEvent, type ConversationEvent } from "contracts";
import type { createConversation } from "../../pi/conversation/conversation";
import type { Subscriber } from "./event-stream";

export function createConversationViews(
  conversation: ReturnType<typeof createConversation>,
  subscribers: Set<Subscriber>,
  canDeliver?: (controller: string) => boolean,
) {
  const views = new Map<string | undefined, string | null>();

  function snapshot(subscriber: Subscriber) {
    const id = views.get(subscriber.controller);
    if (!id || (!conversation.hasRetained(id) && conversation.snapshot().session?.sessionId !== id))
      return { type: "conversation-state" as const, session: null };
    return conversation.snapshot(id);
  }

  return {
    snapshot,
    project(subscriber: Subscriber, event: ConversationEvent): ConversationEvent | undefined {
      if (event.type === "conversation-state") {
        const selected = views.get(subscriber.controller);
        if (selected && event.session?.sessionId === selected && conversation.hasRetained(selected))
          return event;
        return snapshot(subscriber);
      }
      if (views.get(subscriber.controller) === event.sessionId) return event;
      if (event.type === "conversation-notice") return event.level === "info" ? undefined : event;
      if (event.type !== "conversation-event") return undefined;
      const { type } = event.event;
      if (type === "agent_start" || type === "agent_settled")
        return { type: event.type, sessionId: event.sessionId, event: { type } };
      if (
        type === "tool_execution_end" &&
        "isError" in event.event &&
        event.event.isError === false &&
        "interrupted" in event.event &&
        event.event.interrupted === true
      ) {
        const signal = {
          type,
          isError: false,
          interrupted: true,
          ...("toolName" in event.event &&
            typeof event.event.toolName === "string" && { toolName: event.event.toolName }),
        };
        return {
          type: event.type,
          sessionId: event.sessionId,
          event: signal,
        };
      }
      if (
        type === "tool_execution_end" &&
        "isError" in event.event &&
        event.event.isError === true
      ) {
        const signal = {
          type,
          isError: true,
          ...("toolName" in event.event &&
            typeof event.event.toolName === "string" && { toolName: event.event.toolName }),
        };
        return {
          type: event.type,
          sessionId: event.sessionId,
          event: signal,
        };
      }
      return undefined;
    },
    select(controller: string | undefined, sessionId: string | null, selectionId?: string) {
      if (controller && canDeliver && !canDeliver(controller)) return;
      views.set(controller, sessionId);
      for (const subscriber of subscribers) {
        if (subscriber.controller === controller) {
          const state = { ...snapshot(subscriber), ...(selectionId && { selectionId }) };
          subscriber.enqueue({
            name: state.type,
            data: JSON.stringify(validateConversationEvent(state)),
          });
        }
      }
    },
    has: (controller: string) => views.has(controller),
    get: (controller: string | undefined) => views.get(controller),
    hasOther: (sessionId: string, controller: string | undefined) =>
      [...views].some(([owner, selected]) => owner !== controller && selected === sessionId),
    forget: (controller: string) => views.delete(controller),
  };
}
