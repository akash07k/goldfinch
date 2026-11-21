import { existsSync } from "node:fs";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";

export function forkableText(entry: SessionEntry) {
  if (entry.type !== "message" || entry.message.role !== "user") return undefined;
  const text =
    typeof entry.message.content === "string"
      ? entry.message.content
      : entry.message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("");
  return text || undefined;
}

export function branchSession(source: SessionManager, targetId: string, position: "before" | "at") {
  const entry = source.getEntry(targetId);
  if (!entry) throw new Error("The selected history entry no longer exists.");
  let targetLeaf: string | null = entry.id;
  let selectedText: string | undefined;
  if (position === "before") {
    if (entry.type !== "message" || entry.message.role !== "user")
      throw new Error("Select a user message to fork.");
    targetLeaf = entry.parentId;
    selectedText = forkableText(entry);
    if (!selectedText) throw new Error("Select a user message with text to fork.");
  }
  const sourceFile = source.getSessionFile();
  if (!source.isPersisted() || !sourceFile)
    throw new Error("This session cannot be forked because it has no session file.");
  if (!targetLeaf) {
    const manager = SessionManager.create(source.getCwd(), source.getCustomSessionDir());
    manager.newSession({ parentSession: sourceFile });
    return { manager, selectedText };
  }
  if (!existsSync(sourceFile))
    throw new Error("This session has not been saved yet. Send a message before branching.");
  const manager = SessionManager.open(sourceFile, source.getCustomSessionDir(), source.getCwd());
  if (!manager.createBranchedSession(targetLeaf)) throw new Error("Cannot create the branch.");
  return { manager, selectedText };
}
