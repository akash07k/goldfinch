import type { ConversationState, SessionDiscovery } from "contracts";
import { sessionNames, sessionReference } from "../sessions/session-names";

export function BackgroundDiagnostics({
  sessions,
  discovery,
}: {
  sessions: ConversationState["background"];
  discovery?: SessionDiscovery;
}) {
  const issues = sessions?.flatMap((session) => {
    const diagnostics = session.diagnostics.filter(
      (diagnostic) => diagnostic.type === "error" || diagnostic.type === "warning",
    );
    return diagnostics.length ? [{ session, diagnostics }] : [];
  });
  if (!issues?.length) return null;
  const names = sessionNames(discovery, {
    type: "conversation-state",
    session: null,
    background: sessions,
  });
  return (
    <section aria-labelledby="background-errors-title">
      <p id="background-errors-title">Background session errors and warnings</p>
      {issues.map(({ session, diagnostics }) => (
        <div key={session.sessionId}>
          <p>
            {session.cwd} - Session {sessionReference(names, session.sessionId)}
          </p>
          {diagnostics.map((diagnostic, index) => (
            <p key={index}>{diagnostic.message}</p>
          ))}
        </div>
      ))}
    </section>
  );
}
