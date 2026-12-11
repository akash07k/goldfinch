import type { ConversationRuntime } from "./conversation-runtime";
import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import type { createQueueRecalls } from "../messaging/queue/queue-recall";
import { assertFinishedSession } from "../../sessions/manager";
import { persistSessionHistory } from "../../sessions/session-persistence";
import { shutdownSession } from "./conversation-shutdown";

export function releaseConversationRuntime(record: ConversationRuntime) {
  if (record.release) return record.release;
  record.handoff?.controller.abort();
  record.automaticRefresh?.abort();
  record.stopping = true;
  record.inputs.close();
  const opening = record.opening;
  const release = Promise.resolve().then(async () => {
    if (opening) await opening;
    const hasPendingQuestions = Boolean(record.questions?.pending().length);
    let interruption: Promise<void>;
    try {
      interruption = Promise.resolve(record.questions?.interruptAll());
    } catch (error) {
      interruption = Promise.reject(error);
    }
    const session = record.session;
    if (!session) {
      record.transcript?.close();
      await interruption;
      return [];
    }
    try {
      session.abortBash();
      const abort = hasPendingQuestions
        ? interruption.then(
            () => session.abort(),
            () => session.abort(),
          )
        : session.abort();
      const results = await Promise.allSettled([
        abort,
        interruption,
        ...record.submissions,
        ...record.modelChanges,
        ...(record.navigation ? [record.navigation] : []),
        ...(record.stopPending ? [record.stopPending] : []),
        ...(record.compactionFlush ? [record.compactionFlush] : []),
        // Request callers report operation failures; shutdown only waits for settlement.
        Promise.allSettled(record.operations),
      ]);
      const [aborted, interrupted] = results;
      if (aborted.status === "rejected") {
        if (interrupted.status === "rejected")
          throw new AggregateError([interrupted.reason, aborted.reason], "Cannot release session");
        throw aborted.reason;
      }
      const failure =
        interrupted.status === "rejected"
          ? interrupted
          : results.slice(2).find((result) => result.status === "rejected");
      if (failure?.status !== "rejected") return await shutdownSession(session);
      try {
        await shutdownSession(session);
      } catch (error) {
        throw new AggregateError([failure.reason, error], "Work and session shutdown failed");
      }
      throw failure.reason;
    } finally {
      try {
        record.transcript?.close();
      } finally {
        session.dispose();
      }
    }
  });
  return (record.release = release.then(
    async (result) => {
      if (record.manager.getSessionFile() !== record.sessionFileAtOpen)
        throw new Error("The Pi session changed while it was open");
      persistSessionHistory(record.manager, record.existedAtOpen, "usage");
      await assertFinishedSession({ parseSessionEntries }, record.manager, record.existedAtOpen);
      return result;
    },
    (error: unknown) => {
      try {
        if (record.manager.getSessionFile() !== record.sessionFileAtOpen)
          throw new Error("The Pi session changed while it was open");
        persistSessionHistory(record.manager, record.existedAtOpen, "usage");
      } catch (persistenceError) {
        throw new AggregateError(
          [error, persistenceError],
          "Session release and usage persistence failed",
        );
      }
      throw error;
    },
  ));
}

export function stopConversationRuntime(
  record: ConversationRuntime,
  recalls: ReturnType<typeof createQueueRecalls>,
  preparingQuit: () => boolean,
  closed: () => boolean,
  publish: () => void,
  owner: string | null = null,
) {
  if (record.stopPending) return record.stopPending;
  if (record.release) throw new Error("The conversation is closing.");
  if (record.handoff?.kind === "live" && record.handoff.phase === "writing")
    record.handoff.controller.abort();
  record.stopping = true;
  record.inputs.cancelAll();
  publish();
  const pending = Promise.resolve().then(async () => {
    const failures: unknown[] = [];
    let batch: ReturnType<typeof recalls.begin> | undefined;
    let captureFailed = false;
    try {
      record.session?.abortBash();
      try {
        await record.questions?.interruptAll();
      } catch (error) {
        failures.push(error);
      }
      if (!preparingQuit() && record.session?.isStreaming && !record.compacting) {
        try {
          batch = recalls.begin(record.manager.getSessionId(), owner);
          batch.capture();
        } catch (error) {
          captureFailed = true;
          failures.push(error);
        }
      }
      const results = await Promise.allSettled([record.session?.abort(), ...record.submissions]);
      for (const result of results) if (result.status === "rejected") failures.push(result.reason);
      if (batch && !captureFailed) {
        try {
          batch.capture();
        } catch (error) {
          failures.push(error);
        }
      }
      const recallId = batch?.finish();
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Cannot stop the conversation");
      return recallId;
    } finally {
      record.stopPending = undefined;
      if (!closed() && !record.release) record.stopping = false;
      publish();
    }
  });
  record.stopPending = pending;
  return pending;
}
