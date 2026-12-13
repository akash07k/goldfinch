import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { ConversationRuntime } from "./conversation-runtime";
import { hasPendingRequests } from "./conversation-runtime";

type SessionActivity = {
  status: ConversationRuntime["status"];
  navigating?: boolean;
  stopping?: boolean;
  inputs: { pending: () => readonly unknown[] };
  questions?: { pending: () => readonly unknown[] };
  submissions: ReadonlySet<unknown>;
  session?: { readonly isIdle: boolean };
};

export function sessionBusy(record: SessionActivity) {
  return (
    record.status === "starting" ||
    record.navigating ||
    record.stopping ||
    hasPendingRequests(record) ||
    record.submissions.size > 0 ||
    Boolean(record.session && !record.session.isIdle)
  );
}

export function sessionQueued(record: ConversationRuntime, pendingRecall: boolean) {
  return Boolean(
    record.session?.pendingMessageCount || record.compactionMessages.length || pendingRecall,
  );
}

export function quitSessionName(manager: SessionManager) {
  let name = manager.getSessionName();
  if (!name) {
    for (const entry of manager.getEntries()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const content = entry.message.content;
      name =
        typeof content === "string"
          ? content
          : content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join(" ");
      if (name) break;
    }
  }
  if (name) {
    const characters = Array.from(name.replaceAll("\0", " ").replace(/\s+/g, " ").trim());
    name = characters.slice(0, 120).join("") + (characters.length > 120 ? "..." : "");
  }
  return name;
}
