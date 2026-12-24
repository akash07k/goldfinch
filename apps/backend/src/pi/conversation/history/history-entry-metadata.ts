import type { SessionTreeNode } from "@earendil-works/pi-coding-agent";
import type { SessionHistory } from "contracts";
import { clearedEntryType } from "../../sessions/manager";

type Metadata = Pick<
  SessionHistory["entries"][number],
  "searchText" | "filters" | "bookmark" | "bookmarkTime"
>;

function textContent(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) =>
      part &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
        ? part.text
        : "",
    )
    .join("");
}

export function historyEntryMetadata(
  node: SessionTreeNode,
  leafId: string | null,
  tool?: string,
): Metadata {
  const { entry } = node;
  const parts: string[] = node.label ? [node.label] : [];
  switch (entry.type) {
    case "message":
      parts.push(entry.message.role);
      if (tool) parts.push(tool);
      if ("content" in entry.message) parts.push(textContent(entry.message.content).slice(0, 200));
      if (entry.message.role === "assistant" && entry.message.errorMessage)
        parts.push(entry.message.errorMessage.slice(0, 200));
      if (
        entry.message.role === "bashExecution" &&
        "command" in entry.message &&
        typeof entry.message.command === "string"
      )
        parts.push(entry.message.command);
      break;
    case "custom_message":
      parts.push(
        entry.customType,
        typeof entry.content === "string"
          ? entry.content
          : textContent(entry.content).slice(0, 200),
      );
      break;
    case "compaction":
      parts.push("compaction");
      break;
    case "branch_summary":
      parts.push("branch summary", entry.summary);
      break;
    case "session_info":
      parts.push("title", entry.name ?? "");
      break;
    case "model_change":
      parts.push("model", entry.modelId);
      break;
    case "thinking_level_change":
      parts.push("thinking", entry.thinkingLevel);
      break;
    case "custom":
      parts.push("custom", entry.customType);
      if (entry.customType === clearedEntryType) parts.push("Context cleared");
      break;
    case "context_edit":
      parts.push("context edit", entry.replacement === null ? "omit" : "replace", entry.targetId);
      break;
    case "label":
      parts.push("label", entry.label ?? "");
      break;
  }

  const filters: Metadata["filters"] = [];
  const assistant =
    entry.type === "message" && entry.message.role === "assistant" ? entry.message : undefined;
  const hiddenAssistant =
    assistant &&
    entry.id !== leafId &&
    !textContent(assistant.content).trim() &&
    (!assistant.stopReason ||
      assistant.stopReason === "stop" ||
      assistant.stopReason === "toolUse");
  if (entry.type !== "usage" && !hiddenAssistant) {
    const settings =
      [
        "label",
        "context_edit",
        "custom",
        "model_change",
        "thinking_level_change",
        "session_info",
      ].includes(entry.type) && !(entry.type === "custom" && entry.customType === clearedEntryType);
    if (!settings) {
      filters.push("default");
      if (!(entry.type === "message" && entry.message.role === "toolResult"))
        filters.push("no-tools");
    }
    if (entry.type === "message" && entry.message.role === "user") filters.push("user-only");
    if (node.label !== undefined) filters.push("labeled-only");
    filters.push("all");
  }
  return {
    searchText: parts.join(" "),
    filters,
    ...(node.label !== undefined
      ? {
          bookmark: node.label,
          ...(node.labelTimestamp ? { bookmarkTime: Date.parse(node.labelTimestamp) } : {}),
        }
      : {}),
  };
}
