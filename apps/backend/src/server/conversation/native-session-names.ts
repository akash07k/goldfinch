type NamedSession = { sessionId: string; name?: string };
type Snapshot = { session: NamedSession | null; background?: NamedSession[] };

export function createNativeSessionNames(publish: (sessionId: string, name?: string) => void) {
  let previous = new Map<string, string>();
  return (snapshot: Snapshot) => {
    const sessions = [
      ...(snapshot.session ? [snapshot.session] : []),
      ...(snapshot.background ?? []),
    ];
    const current = new Map(
      sessions.map((session) => [session.sessionId, session.name?.trim() || "Untitled session"]),
    );
    for (const [id, name] of current) {
      if (previous.get(id) !== name) publish(id, name);
    }
    for (const id of previous.keys()) {
      if (!current.has(id)) publish(id);
    }
    previous = current;
  };
}
