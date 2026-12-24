import { sessionPrefix, type ConversationState, type SessionDiscovery } from "contracts";

export function sessionNames(
  discovery: SessionDiscovery | undefined,
  conversation: ConversationState | undefined,
) {
  const names = new Map<string, string>();
  if (discovery?.type === "session-discovery") {
    for (const directory of discovery.directories) {
      for (const session of directory.sessions) {
        const label = session.name?.trim() || session.firstMessage.trim();
        if (label) names.set(session.id, label);
        else if (!names.has(session.id)) names.set(session.id, "Untitled session");
      }
    }
  }
  for (const session of [
    ...(conversation?.session ? [conversation.session] : []),
    ...(conversation?.background ?? []),
  ]) {
    const label = session.name?.trim();
    if (label) names.set(session.sessionId, label);
    else if (!names.has(session.sessionId)) names.set(session.sessionId, "Untitled session");
  }
  return names;
}

export function sessionReference(names: ReadonlyMap<string, string>, sessionId: string) {
  return names.get(sessionId) || "Unavailable session";
}

export function sessionMessage(message: string, sessionId: string, label: string) {
  const prefix = `Session ${sessionId}: `;
  const suffix = ` Session: ${sessionId}`;
  if (message.startsWith(prefix)) return `${sessionPrefix(label)}${message.slice(prefix.length)}`;
  if (message.endsWith(suffix)) return `${message.slice(0, -suffix.length)} Session: ${label}`;
  return message;
}
