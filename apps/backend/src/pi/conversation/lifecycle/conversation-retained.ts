import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { sameExportLocation } from "../transfer/conversation-export";
import type { ConversationRuntime } from "./conversation-runtime";
import { assertRetainedHistory, hasUsage, samePath } from "../../sessions/manager";
import { releaseConversationRuntime } from "./conversation-stop";
import { sessionBusy, sessionQueued } from "./quit-session";

export function retainedSessions(
  retained: Map<string, ConversationRuntime>,
  current: () => ConversationRuntime | undefined,
  publish: () => void,
  assertAdmission: () => void,
  hasPendingRecall: (sessionId: string) => boolean,
  assertEditorUpdatesSettled: (sessionId: string) => void,
) {
  async function releaseClearedSession(sessionId: string, destinationId: string) {
    assertAdmission();
    const record = retained.get(sessionId);
    const destination = retained.get(destinationId);
    if (!destination?.session || destination.status !== "ready" || destination.release)
      throw new Error("The new session is no longer ready.");
    if (!record?.session || record.status !== "ready" || record.release || record === current())
      throw new Error("The source session is no longer available for release.");
    if (
      sessionBusy(record) ||
      sessionQueued(record, hasPendingRecall(sessionId)) ||
      record.preflighting ||
      record.compacting ||
      record.compactionFlush ||
      record.modelChanges.size ||
      record.operations.size ||
      record.shellRunning ||
      record.reloading ||
      record.handoff
    )
      throw new Error("The source session has active or queued work and remains open.");
    assertEditorUpdatesSettled(sessionId);
    assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    const release = releaseConversationRuntime(record);
    publish();
    try {
      const errors = await release;
      record.session = undefined;
      record.status = "closed";
      if (errors.length)
        throw new Error(
          `The source closed, but extension shutdown failed: ${errors.map((error) => error.error).join("; ")}`,
        );
    } catch (error) {
      record.session = undefined;
      if (record.status !== "closed") record.status = "failed";
      throw error;
    } finally {
      publish();
    }
  }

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
        if (record.status === "closed") {
          assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
          record.manager.appendSessionInfo(name);
          publish();
          return true;
        }
        if (record.status === "failed") {
          throw new Error("The session failed to start. Reopen it before renaming.");
        }
        if (!record.session || record.status !== "ready" || record.release) {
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
    releaseClearedSession,
    retainedManager,
    renameRetained,
    retainedConflicts,
    assertExportLocation,
    releasedUsageFiles,
  };
}
