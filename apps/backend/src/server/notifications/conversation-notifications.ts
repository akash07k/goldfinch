import {
  addedDiagnostics,
  createConversationAnnouncements,
  mcpSignInUrl,
  type ConversationEvent,
  type ConversationState,
  type NotificationDraft,
} from "contracts";

export function pendingNotifications(state: ConversationState) {
  return [...(state.session ? [state.session] : []), ...(state.background ?? [])].flatMap(
    (session) => [
      ...session.inputs.map(({ id, sessionId, title, method }) => ({
        id,
        sessionId,
        title,
        method,
        cwd: session.cwd,
        ...(session.sessionFile && { sessionFile: session.sessionFile }),
      })),
      ...(session.questions ?? []).map(({ id, sessionId, form }) => ({
        id,
        sessionId,
        title: form.message,
        method: "question" as const,
        cwd: session.cwd,
        ...(session.sessionFile && { sessionFile: session.sessionFile }),
      })),
    ],
  );
}

export function createConversationNotifications(record: (entry: NotificationDraft) => void) {
  const diagnostics = new Map<string, NonNullable<ConversationState["session"]>["diagnostics"]>();
  // Warnings already recorded as notices, so their diagnostic copy is not recorded again.
  const noticed = new Set<string>();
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
        if (event.level === "warning")
          noticed.add(JSON.stringify([event.sessionId, event.message]));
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
        const previous = diagnostics.get(session.sessionId) ?? [];
        for (const item of addedDiagnostics(previous, session.diagnostics)) {
          if (
            item.type === "warning" &&
            item.message.trim() &&
            !noticed.delete(JSON.stringify([session.sessionId, item.message]))
          ) {
            record({
              source: "backend",
              kind: "warning",
              message: item.message,
              sessionId: session.sessionId,
            });
          }
        }
        diagnostics.set(session.sessionId, [...session.diagnostics]);
      }
    },
  };
}
