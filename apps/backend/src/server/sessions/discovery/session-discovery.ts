import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { validateSessionDiscovery, type Settings } from "contracts";
import { discoverSessions } from "../../../pi/sessions/discovery/discovery";
import { watchSessionDiscovery } from "../../../pi/sessions/discovery/discovery-watcher";

export function createSessionDiscovery(
  getSettings: () => Settings,
  getKnownCwds: () => Promise<{
    cwds: string[];
    errors: Awaited<ReturnType<typeof discoverSessions>>["errors"];
  }>,
  retainedConflicts: () => { path: string; kind: "external-change"; message: string }[],
  reportError: (error: Error) => void,
  broadcast: (data: string) => void,
  isChat?: (cwd: string) => boolean,
) {
  let latest: string | undefined;
  let watcher: ReturnType<typeof watchSessionDiscovery> | undefined;

  function publish(value: unknown) {
    latest = JSON.stringify(validateSessionDiscovery(value));
    broadcast(latest);
  }

  function start() {
    if (!watcher)
      watcher = watchSessionDiscovery(
        async () => {
          const agentDir = getAgentDir();
          const known = await getKnownCwds();
          const snapshot = await discoverSessions({
            agentDir,
            defaultRoot: join(agentDir, "sessions"),
            customRoots: getSettings().sessionRoots ?? [],
            knownCwds: known.cwds,
            environmentSessionDir: process.env.PI_CODING_AGENT_SESSION_DIR,
            now: new Date(),
          });
          return { ...snapshot, errors: [...snapshot.errors, ...known.errors] };
        },
        (snapshot) => {
          publish({
            type: "session-discovery",
            directories: snapshot.directories.map((group) => ({
              cwd: group.cwd,
              ...(isChat?.(group.cwd) ? { kind: "chat" as const } : {}),
              sessions: group.sessions.map((session) => ({
                id: session.id,
                path: session.path,
                cwd: session.cwd,
                ...(session.name ? { name: session.name } : {}),
                ...(session.parentSessionPath
                  ? { parentSessionPath: session.parentSessionPath }
                  : {}),
                modified: session.modified.toISOString(),
                messageCount: session.messageCount,
                firstMessage: session.firstMessage,
              })),
              today: group.today.map((session) => session.path),
              yesterday: group.yesterday.map((session) => session.path),
              last7Days: group.last7Days.map((session) => session.path),
              last15Days: group.last15Days.map((session) => session.path),
              last30Days: group.last30Days.map((session) => session.path),
            })),
            errors: [...snapshot.errors, ...retainedConflicts()],
          });
        },
        (error) => {
          publish({
            type: "session-discovery-error",
            message: "Cannot refresh sessions. Retrying automatically.",
          });
          reportError(error);
        },
      );
    return latest;
  }

  return {
    start,
    refresh: () => watcher?.refresh(),
    async close() {
      await watcher?.close();
    },
  };
}
