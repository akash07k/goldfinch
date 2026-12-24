import type { ConversationState } from "contracts";
import { Button } from "@/components/ui/button";

type Background = NonNullable<ConversationState["background"]>;

export function BackgroundSessionList({
  sessions,
  canOpen,
  showPaths,
  onOpen,
}: {
  sessions: Background;
  canOpen: boolean;
  showPaths: boolean;
  onOpen: (cwd: string, sessionFile: string) => void;
}) {
  if (!sessions.length) return null;
  return (
    <section aria-label="Other sessions">
      <h3>Other sessions</h3>
      <ul>
        {sessions.map((session) => (
          <li key={session.sessionId}>
            <Button
              type="button"
              variant="outline"
              disabled={!canOpen || session.status === "starting"}
              onClick={() => {
                if (session.sessionFile) onOpen(session.cwd, session.sessionFile);
              }}
            >
              {session.name || "Untitled session"}
              {showPaths
                ? ` - ${session.sessionFile}`
                : !session.name && session.sessionFile
                  ? ` - ${session.sessionFile.split(/[\\/]/u).at(-1)}`
                  : ""}
              {session.status === "starting" ? " - starting" : ""}
              {session.status === "closed" ? " - closed" : ""}
              {session.waiting ? " - waiting for input" : ""}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
