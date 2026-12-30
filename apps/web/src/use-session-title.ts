import { useEffect, useMemo } from "react";
import type { ConversationState, SessionDiscovery } from "contracts";
import type { TranscriptMessage } from "./transcript/data/transcript-messages";
import { sessionPathKey } from "./sessions/session-path";

export function useSessionTitle(
  session: ConversationState["session"] | null | undefined,
  sessionList: SessionDiscovery | undefined,
  messages: TranscriptMessage[],
) {
  const sessionFile = session?.sessionFile && sessionPathKey(session.sessionFile);
  const discovered = useMemo(() => {
    if (sessionList?.type !== "session-discovery" || !sessionFile) return;
    for (const directory of sessionList.directories) {
      const match = directory.sessions.find((item) => sessionPathKey(item.path) === sessionFile);
      if (match) return match;
    }
  }, [sessionList, sessionFile]);
  const firstPart = messages
    .find((message) => message.role === "user")
    ?.parts.find((part) => part.type === "text");
  const firstMessage = firstPart?.type === "text" ? firstPart.text : undefined;
  const label =
    discovered?.name ||
    (discovered?.messageCount ? discovered.firstMessage : firstMessage) ||
    (session?.kind === "chat" ? "New chat" : "New session");
  const title = session
    ? `${label}${session.extensionUI?.title ? ` — ${session.extensionUI.title}` : ""} — Goldfinch`
    : "Goldfinch";
  useEffect(() => {
    document.title = title;
  }, [title]);
  return label;
}
