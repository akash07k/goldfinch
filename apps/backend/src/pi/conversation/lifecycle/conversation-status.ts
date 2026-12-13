import { randomUUID } from "node:crypto";
import type { ConversationEvent } from "contracts";
import type { BackendLogger } from "../../../diagnostics/logging";
import type { ConversationRuntime } from "./conversation-runtime";
import { hasPendingRequests } from "./conversation-runtime";
import { sessionBusy } from "./quit-session";

export function conversationStatus(record: ConversationRuntime) {
  const { session } = record;
  const activity =
    record.status === "starting" || record.status === "closed" || record.status === "failed"
      ? record.status
      : record.stopping
        ? "stopping"
        : hasPendingRequests(record)
          ? "waiting"
          : record.compacting || session?.isCompacting
            ? "compacting"
            : session?.isStreaming
              ? "streaming"
              : sessionBusy(record)
                ? "working"
                : "idle";
  const model = session?.model;
  const contextUsage = session?.getContextUsage();
  return {
    activity,
    ...(model ? { model: { provider: model.provider, id: model.id, name: model.name } } : {}),
    ...(session
      ? {
          hideThinkingBlock: session.settingsManager.getSettings().hideThinkingBlock,
          thinkingLevel: session.thinkingLevel,
          thinkingLevels: session.getAvailableThinkingLevels(),
        }
      : {}),
    ...(contextUsage ? { contextUsage } : {}),
  } as const;
}

export function publishContextUsage(
  record: ConversationRuntime,
  active: () => boolean,
  publish: (event: ConversationEvent) => void,
  reportError: (error: Error) => void,
) {
  const session = record.session;
  if (!session) return;
  // Pi persists the completed message after notifying its listeners.
  queueMicrotask(() => {
    if (!active() || record.session !== session) return;
    try {
      publish({
        type: "conversation-context-usage",
        sessionId: record.manager.getSessionId(),
        contextUsage: session.getContextUsage() ?? null,
      });
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function recordResponseOutcome(
  record: ConversationRuntime,
  aborted: boolean,
  logger?: BackendLogger,
) {
  record.pendingShellResults = undefined;
  record.responseOutcome = {
    id: randomUUID(),
    status: aborted ? "stopped" : record.responseFailed ? "failed" : "finished",
  };
  if (record.responseOutcome.status === "failed") logger?.error("Agent response failed");
  else if (record.responseOutcome.status === "stopped") logger?.info("Agent response stopped");
  else logger?.info("Agent response finished");
}
