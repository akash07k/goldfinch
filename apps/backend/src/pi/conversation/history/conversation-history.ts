import { parseSessionEntries, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import type {
  ConversationEvent,
  HistoryLabel,
  HistoryNavigation,
  HistoryNavigationResult,
  SessionHistory,
} from "contracts";
import type { ConversationRuntime } from "../lifecycle/conversation-runtime";
import { hasPendingRequests } from "../lifecycle/conversation-runtime";
import { assertRetainedHistory } from "../../sessions/manager";
import { historyEntryMetadata } from "./history-entry-metadata";
import { forkableText } from "../branch/branch-session";

function contentSummary(content: unknown) {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .flatMap((part: unknown) => {
              if (!part || typeof part !== "object" || !("type" in part)) return [];
              if (part.type === "text" && "text" in part && typeof part.text === "string")
                return [part.text];
              if (part.type === "image") return ["[Image]"];
              if (part.type === "toolCall" && "name" in part && typeof part.name === "string")
                return [`Tool: ${part.name}`];
              return [];
            })
            .join(" ")
        : "";
  const characters = Array.from(text.replaceAll("\0", " ").replace(/\s+/g, " ").trim());
  return characters.slice(0, 120).join("") + (characters.length > 120 ? "..." : "");
}

function entryLabel(entry: SessionEntry) {
  switch (entry.type) {
    case "message": {
      const message = entry.message;
      if (message.role === "bashExecution") return `Shell: ${contentSummary(message.command)}`;
      const text = "content" in message ? contentSummary(message.content) : "";
      return `${message.role}${text ? `: ${text}` : ""}`;
    }
    case "custom_message": {
      const text = contentSummary(entry.content);
      return `Extension message: ${entry.customType}${text ? `: ${text}` : ""}`;
    }
    case "model_change":
      return `Model: ${entry.provider}/${entry.modelId}`;
    case "thinking_level_change":
      return `Thinking: ${entry.thinkingLevel}`;
    case "compaction":
      return `Compaction: ${contentSummary(entry.summary)}`;
    case "branch_summary":
      return `Branch summary: ${contentSummary(entry.summary)}`;
    case "custom":
      return `Extension entry: ${entry.customType}`;
    case "session_info":
      return `Session information${entry.name ? `: ${entry.name}` : ""}`;
    case "label":
      return "Label change";
    case "context_edit":
      return "Context edit";
    case "usage":
      return `Usage: ${entry.kind}`;
  }
}

export function conversationHistory(
  retained: Map<string, ConversationRuntime>,
  assertAdmission: () => void,
  publish: (event?: ConversationEvent) => void,
  hasPendingRecall: (sessionId: string) => boolean,
  stop: (sessionId: string, owner?: string | null) => Promise<string | undefined>,
) {
  function selected(sessionId: string) {
    assertAdmission();
    const record = retained.get(sessionId);
    if (
      !record?.session ||
      record.status !== "ready" ||
      record.release ||
      record.manager.getSessionId() !== sessionId
    )
      throw new Error("The conversation is no longer selected or ready.");
    assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    return { record, session: record.session };
  }

  function history(sessionId: string): SessionHistory {
    const { record, session } = selected(sessionId);
    const leafId = record.manager.getLeafId();
    const entries: SessionHistory["entries"] = [];
    const stack = record.manager
      .getTree()
      .reverse()
      .map((node) => ({ node, parentId: null as string | null }));
    while (stack.length) {
      const { node, parentId } = stack.pop()!;
      entries.push({
        id: node.entry.id,
        parentId,
        label: entryLabel(node.entry),
        ...historyEntryMetadata(node, leafId),
        restoresText:
          (node.entry.type === "message" && node.entry.message.role === "user") ||
          node.entry.type === "custom_message",
        ...(forkableText(node.entry) !== undefined ? { forkable: true } : {}),
      });
      for (let index = node.children.length - 1; index >= 0; index--) {
        stack.push({ node: node.children[index]!, parentId: node.entry.id });
      }
    }
    const latestUserMessage = record.manager
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "user");
    return {
      sessionId,
      leafId,
      treeFilterMode: session.settingsManager.getTreeFilterMode(),
      latestUserMessageId: latestUserMessage?.id ?? null,
      entries,
    };
  }

  function unsettled({ record, session }: ReturnType<typeof selected>, sessionId: string) {
    return (
      record.stopping ||
      record.navigating ||
      record.preflighting ||
      record.compacting ||
      record.compactionFlush ||
      session.isCompacting ||
      !session.isIdle ||
      record.submissions.size > 0 ||
      record.modelChanges.size > 0 ||
      hasPendingRequests(record) ||
      hasPendingRecall(sessionId) ||
      session.pendingMessageCount > 0 ||
      record.compactionMessages.length > 0
    );
  }

  async function navigateHistory({
    sessionId,
    targetId,
    expectedLeafId,
    summarize,
    customInstructions,
  }: HistoryNavigation): Promise<HistoryNavigationResult> {
    const { record, session } = selected(sessionId);
    const leafId = record.manager.getLeafId();
    if (leafId !== expectedLeafId) throw new Error("History changed. Reopen the history tree.");
    if (!record.manager.getEntry(targetId)) throw new Error("The history entry no longer exists.");
    if (record.navigating) throw new Error("Wait for history navigation to finish.");
    if (targetId === leafId) return { sessionId, status: "current", leafId };
    if (unsettled({ record, session }, sessionId)) {
      throw new Error("Wait for the conversation and queue recall to settle before navigating.");
    }
    record.navigating = true;
    publish();
    try {
      const pending = session.navigateTree(targetId, { summarize, customInstructions });
      record.navigation = pending;
      const result = await pending;
      if (!result.aborted && !result.cancelled)
        publish({
          type: "conversation-notice",
          sessionId,
          message: "Conversation history changed.",
          level: "info",
        });
      return {
        sessionId,
        status: result.aborted ? "aborted" : result.cancelled ? "cancelled" : "navigated",
        leafId: record.manager.getLeafId(),
        ...(result.editorText !== undefined ? { editorText: result.editorText } : {}),
      };
    } finally {
      record.navigation = undefined;
      record.navigating = false;
      publish();
    }
  }

  async function stopHistory(
    { sessionId, targetId, expectedLeafId }: HistoryNavigation,
    owner: string | null = null,
  ) {
    const { record, session } = selected(sessionId);
    const leafId = record.manager.getLeafId();
    if (leafId !== expectedLeafId) throw new Error("History changed. Reopen the history tree.");
    if (!record.manager.getEntry(targetId)) throw new Error("The history entry no longer exists.");
    if (targetId === leafId) return { ok: true as const, stopped: false };
    if (
      record.stopping ||
      record.navigating ||
      record.preflighting ||
      record.compacting ||
      record.compactionFlush ||
      session.isCompacting ||
      record.modelChanges.size > 0 ||
      hasPendingRequests(record) ||
      hasPendingRecall(sessionId) ||
      record.compactionMessages.length > 0
    )
      throw new Error("Wait for the conversation and queue recall to settle before navigating.");
    if (!session.isStreaming) {
      if (!session.isIdle || record.submissions.size > 0 || session.pendingMessageCount > 0)
        throw new Error("Wait for the conversation to finish before navigating history.");
      return { ok: true as const, stopped: false };
    }
    const recallId = await stop(sessionId, owner);
    return { ok: true as const, stopped: true, ...(recallId ? { recallId } : {}) };
  }

  function cancelHistory(sessionId: string) {
    const { record, session } = selected(sessionId);
    if (!record.navigating || !record.navigation)
      throw new Error("No history navigation is in progress.");
    session.abortBranchSummary();
  }

  function labelHistory({ sessionId, targetId, expectedLeafId, label }: HistoryLabel) {
    const selectedSession = selected(sessionId);
    const { record } = selectedSession;
    if (record.manager.getLeafId() !== expectedLeafId)
      throw new Error("History changed. Reopen the history tree.");
    if (!record.manager.getEntry(targetId)) throw new Error("The history entry no longer exists.");
    if (unsettled(selectedSession, sessionId))
      throw new Error(
        "Wait for the conversation and queue recall to settle before labeling history.",
      );
    const file = record.manager.getSessionFile();
    if (!file || !existsSync(file))
      throw new Error("This session is not saved yet. Send a message before labeling history.");
    record.manager.appendLabelChange(targetId, label?.trim() || undefined);
    try {
      publish();
      const updated = history(sessionId);
      publish({
        type: "conversation-notice",
        sessionId,
        message: "A conversation history label changed.",
        level: "info",
      });
      return updated;
    } catch (error) {
      throw new Error("The label may have been saved, but history could not be refreshed.", {
        cause: error,
      });
    }
  }

  return { history, navigateHistory, stopHistory, cancelHistory, labelHistory };
}
