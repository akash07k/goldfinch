import { randomUUID } from "node:crypto";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

type Manager = Pick<SessionManager, "getEntry" | "getLeafEntry">;

export const transcriptPageSize = 50;

export function createHistoryRevision(manager: Manager): () => string {
  let leaf = manager.getLeafEntry()?.id;
  let revision = randomUUID();
  return () => {
    let current = manager.getLeafEntry();
    const nextLeaf = current?.id;
    if (leaf !== nextLeaf) {
      while (current && current.id !== leaf && current.type !== "context_edit")
        current = current.parentId ? manager.getEntry(current.parentId) : undefined;
      if (leaf && current?.id !== leaf) revision = randomUUID();
      leaf = nextLeaf;
    }
    return revision;
  };
}

function visibleKind(entry: SessionEntry): "separate" | "assistant" | undefined {
  if (entry.type === "custom_message") return entry.display ? "assistant" : undefined;
  if (entry.type !== "message") return;
  const message = entry.message;
  if (message.role === "user" || message.role === "bashExecution") return "separate";
  if (
    message.role === "assistant" ||
    message.role === "toolResult" ||
    (message.role === "custom" && message.display)
  )
    return "assistant";
}

export function transcriptPage(
  manager: Manager,
  options: { limit: number; anchor?: string; end?: string },
) {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1)
    throw new Error("Invalid transcript page size.");
  if (Boolean(options.anchor) !== Boolean(options.end))
    throw new Error("Invalid transcript page cursor.");

  const parent = (entry: SessionEntry) =>
    entry.parentId ? manager.getEntry(entry.parentId) : undefined;
  let current = manager.getLeafEntry();
  const anchor = options.anchor ?? current?.id;
  if (options.anchor) {
    while (current && current.id !== options.anchor) {
      if (current.type === "context_edit")
        throw new Error("Transcript history changed. Return to the latest messages.");
      current = parent(current);
    }

    if (!current) throw new Error("Transcript history changed. Return to the latest messages.");
    while (current && current.id !== options.end) current = parent(current);
    if (!current) throw new Error("Transcript history changed. Return to the latest messages.");
  }

  const entries: SessionEntry[] = [];
  let messages = 0;
  let assistant = false;
  while (current) {
    const kind = visibleKind(current);
    if (kind === "separate" || (kind === "assistant" && !assistant)) {
      if (messages === options.limit) break;
      messages++;
    }
    if (kind === "separate") assistant = false;
    else if (kind === "assistant") assistant = true;
    if (current.type === "message" || current.type === "custom_message") entries.push(current);
    current = parent(current);
  }
  entries.reverse();
  return {
    entries,
    ...(anchor ? { anchor } : {}),
    ...(current ? { before: current.id } : {}),
  };
}

export function transcriptPageAfter(
  manager: Manager,
  options: { limit: number; anchor: string; end: string },
) {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1)
    throw new Error("Invalid transcript page size.");
  const parent = (entry: SessionEntry) =>
    entry.parentId ? manager.getEntry(entry.parentId) : undefined;
  const leaf = manager.getLeafEntry();
  let current = leaf;
  let seenAnchor = false;
  const groups: SessionEntry[][] = [];
  let assistant: SessionEntry[] = [];
  let hasNewer = false;
  function add(group: SessionEntry[]) {
    if (!group.length) return;
    groups.push(group);
    if (groups.length > options.limit) {
      groups.shift();
      hasNewer = true;
    }
  }
  function flush() {
    add(assistant);
    assistant = [];
  }
  while (current && current.id !== options.end) {
    if (current.id === options.anchor) seenAnchor = true;
    if (!seenAnchor && current.type === "context_edit")
      throw new Error("Transcript history changed. Return to the latest messages.");
    const kind = visibleKind(current);
    if (kind === "assistant") assistant.push(current);
    else if (kind === "separate") {
      flush();
      add([current]);
    }
    current = parent(current);
  }
  if (current?.id === options.anchor) seenAnchor = true;
  if (!current || !seenAnchor || !leaf)
    throw new Error("Transcript history changed. Return to the latest messages.");
  if (assistant.length) {
    let earlier: SessionEntry | undefined = current;
    while (earlier) {
      const kind = visibleKind(earlier);
      if (kind === "separate") break;
      if (kind === "assistant") assistant.push(earlier);
      earlier = parent(earlier);
    }
  }
  flush();
  const entries = groups.reverse().flatMap((group) => group.reverse());
  const first = entries[0];
  const last = entries.at(-1);
  return {
    anchor: leaf.id,
    entries,
    ...(first?.parentId ? { before: first.parentId } : {}),
    ...(last ? { end: last.id } : {}),
    hasNewer,
  };
}
