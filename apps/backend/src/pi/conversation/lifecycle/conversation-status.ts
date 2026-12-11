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
