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

export function quitSessions(
  records: Iterable<ConversationRuntime>,
  hasPendingRecall: (sessionId: string) => boolean,
) {
  const queued = (record: ConversationRuntime) =>
    sessionQueued(record, hasPendingRecall(record.manager.getSessionId()));
  return [...records]
    .filter(
      (record) =>
        sessionBusy(record) ||
        record.modelChanges.size > 0 ||
        record.operations.size > 0 ||
        queued(record),
    )
    .map((record) => {
      const name = quitSessionName(record.manager);
      return {
        sessionId: record.manager.getSessionId(),
        cwd: record.manager.getCwd(),
        ...(name ? { name } : {}),
        ...(queued(record) ? { queued: true } : {}),
      };
    });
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
