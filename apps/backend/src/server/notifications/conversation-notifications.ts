import {
  createConversationAnnouncements,
  mcpSignInUrl,
  type ConversationEvent,
  type ConversationState,
  type NotificationDraft,
} from "contracts";

export function pendingNotifications(state: ConversationState) {
  return [...(state.session ? [state.session] : []), ...(state.background ?? [])].flatMap(
    (session) =>
      session.inputs.map(({ id, sessionId, title, method }) => ({
        id,
        sessionId,
        title,
        method,
        cwd: session.cwd,
        ...(session.sessionFile && { sessionFile: session.sessionFile }),
      })),
  );
}

export function createConversationNotifications(record: (entry: NotificationDraft) => void) {
  const diagnostics = new Map<string, number>();
  const classifier = createConversationAnnouncements(() => {}, {
    sessionLabel: (sessionId) => sessionId,
    onFeedback(event) {
      if (!["input", "error", "completion", "stopped"].includes(event.kind)) return;
      record({
        source: "backend",
        kind: event.kind === "input" ? "input" : event.kind === "error" ? "error" : "completion",
        message: event.message,
        sessionId: event.sessionId,
      });
    },
  });
  return {
    receive(event: ConversationEvent) {
      classifier.receive(event);
      if (event.type === "conversation-notice" && event.message.trim()) {
        record({
          source: "backend",
          kind: event.level,
          message:
            mcpSignInUrl(event.message) !== undefined
              ? "MCP sign-in is ready. Open the link in the input dialog."
              : event.message,
          sessionId: event.sessionId,
        });
      }
      if (event.type !== "conversation-state") return;
      for (const session of [
        ...(event.session ? [event.session] : []),
        ...(event.background ?? []),
      ]) {
        const seen = Math.min(diagnostics.get(session.sessionId) ?? 0, session.diagnostics.length);
        for (const item of session.diagnostics.slice(seen)) {
          if (item.type === "warning" && item.message.trim()) {
            record({
              source: "backend",
              kind: "warning",
              message: item.message,
              sessionId: session.sessionId,
            });
          }
        }
        diagnostics.set(session.sessionId, session.diagnostics.length);
      }
    },
  };
}
