import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { sameExportLocation } from "../transfer/conversation-export";
import type { ConversationRuntime } from "./conversation-runtime";
import { assertRetainedHistory, hasUsage, samePath } from "../../sessions/manager";

export function retainedSessions(
  retained: Map<string, ConversationRuntime>,
  current: () => ConversationRuntime | undefined,
  publish: () => void,
) {
  function retainedManager(cwd: string, sessionFile: string) {
    const selected = current();
    if (selected?.status === "failed" && !selected.release) {
      const file = selected.manager.getSessionFile();
      if (file && samePath(file, sessionFile) && samePath(selected.manager.getCwd(), cwd)) {
        if (selected.opening) throw new Error("Wait for the session to finish starting.");
        assertRetainedHistory({ parseSessionEntries }, selected.manager, selected.existedAtOpen);
        return selected.manager;
      }
    }
    for (const record of retained.values()) {
      const file = record.manager.getSessionFile();
      if (file && samePath(file, sessionFile) && samePath(record.manager.getCwd(), cwd)) {
        return record.manager;
      }
    }
    return undefined;
  }

  function renameRetained(cwd: string, sessionFile: string, name: string) {
    for (const record of retained.values()) {
      const file = record.manager.getSessionFile();
      if (file && samePath(file, sessionFile) && samePath(record.manager.getCwd(), cwd)) {
        if (!record.session || record.status !== "ready") {
          throw new Error("Wait for the session to finish starting before renaming it.");
        }
        assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
        record.session.setSessionName(name);
        publish();
        return true;
      }
    }
    return false;
  }

  function retainedConflicts() {
    return [...retained.values()].flatMap((record) => {
      const path = record.manager.getSessionFile();
      if (!path) return [];
      try {
        assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
        return [];
      } catch (error) {
        return [
          {
            path,
            kind: "external-change" as const,
            message: error instanceof Error ? error.message : String(error),
          },
        ];
      }
    });
  }

  function assertExportLocation(path: string) {
    for (const record of retained.values()) {
      const file = record.manager.getSessionFile();
      if (file && sameExportLocation(file, path))
        throw new Error("Cannot export over an open session file.");
    }
  }

  async function releasedUsageFiles() {
    const files = await Promise.all(
      [...retained.values()].map(async (record) => {
        if (!record.release || !hasUsage(record.manager)) return undefined;
        const [result] = await Promise.allSettled([record.release]);
        return result?.status === "fulfilled" ? record.manager.getSessionFile() : undefined;
      }),
    );
    return files.filter((file): file is string => Boolean(file));
  }

  return {
    retainedManager,
    renameRetained,
    retainedConflicts,
    assertExportLocation,
    releasedUsageFiles,
  };
}
