import { beginPreflight, type ConversationRuntime } from "../../lifecycle/conversation-runtime";
import { guardSkillExpansion, promptWithCommandErrors } from "../conversation-commands";
import type { createQueueRecalls } from "./queue-recall";

type Message = ConversationRuntime["compactionMessages"][number];

export function isExtensionCommand(record: ConversationRuntime, text: string) {
  if (!text.startsWith("/") || !record.session) return false;
  const space = text.indexOf(" ");
  const name = space === -1 ? text.slice(1) : text.slice(1, space);
  return Boolean(record.session.extensionRunner.getCommand(name));
}

export function compactionQueue(record: ConversationRuntime) {
  const session = record.session;
  if (!session) throw new Error("The conversation is no longer open.");
  return {
    getSteeringMessages: () => [
      ...session.getSteeringMessages(),
      ...record.compactionMessages.filter((message) => message.mode === "steer").map((m) => m.text),
    ],
    getFollowUpMessages: () => [
      ...session.getFollowUpMessages(),
      ...record.compactionMessages
        .filter((message) => message.mode === "followUp")
        .map((m) => m.text),
    ],
    clearQueue() {
      const cleared = session.clearQueue();
      const messages = record.compactionMessages.splice(0);
      record.compactionFlushFailed = false;
      return {
        steering: [
          ...cleared.steering,
          ...messages.filter((message) => message.mode === "steer").map((m) => m.text),
        ],
        followUp: [
          ...cleared.followUp,
          ...messages.filter((message) => message.mode === "followUp").map((m) => m.text),
        ],
      };
    },
  };
}

export function flushCompactionQueue(
  record: ConversationRuntime,
  willRetry: boolean,
  recalls: ReturnType<typeof createQueueRecalls>,
  closed: () => boolean,
  publish: () => void,
  announceDelivery: () => void,
  reportError: (error: Error) => void,
) {
  if (
    closed() ||
    record.release ||
    record.compactionFlush ||
    record.compactionFlushFailed ||
    !record.compactionMessages.length
  )
    return;
  const session = record.session;
  if (!session) return;
  let announced = false;

  function fail(error: unknown, message?: Message) {
    const failure = error instanceof Error ? error : new Error(String(error));
    record.compactionFlushFailed = record.compactionMessages.length > 0;
    if (message)
      recalls.preserveUncertain(record.manager.getSessionId(), message.text, message.mode);
    const held = record.compactionFlushFailed
      ? " Other queued messages are held; press Alt+Q to recall them."
      : "";
    record.diagnostics.push({
      type: "error",
      message: `Cannot deliver a queued compaction message: ${failure.message}. Check the conversation before retrying.${held}`,
    });
    reportError(failure);
    publish();
  }

  const dispatch = async (message: Message) => {
    const finishPreflight = beginPreflight(record);
    publish();
    let accepted = false;
    let settled = false;
    let acknowledge!: (disposition?: "handled" | "started" | "queued") => void;
    let rejectAdmission!: (error: unknown) => void;
    const admission = new Promise<void>((resolve, failAdmission) => {
      rejectAdmission = (error) => {
        if (settled) return;
        settled = true;
        finishPreflight();
        failAdmission(error);
      };
      acknowledge = (disposition) => {
        if (settled) return;
        if (record.stopping && disposition !== "queued") {
          rejectAdmission(new Error("Delivery was interrupted during preflight"));
          return;
        }
        settled = true;
        accepted = true;
        finishPreflight();
        if (!announced) {
          announced = true;
          announceDelivery();
        }
        publish();
        resolve();
      };
    });
    const pending = Promise.resolve().then(async () => {
      if (closed() || record.stopping) throw new Error("Delivery was interrupted before admission");
      if (message.images?.length && !session.model?.input.includes("image"))
        throw new Error("The selected model does not support image attachments.");
      if (willRetry && session.isStreaming) {
        const stopGuard = guardSkillExpansion(session);
        try {
          if (message.mode === "steer") return await session.steer(message.text, message.images);
          return await session.followUp(message.text, message.images);
        } finally {
          stopGuard();
        }
      } else {
        await promptWithCommandErrors(session, message.text, {
          streamingBehavior: message.mode,
          preflightResult: acknowledge,
          images: message.images,
        });
      }
    });
    const tracked = pending.then(() => {});
    void tracked.catch(() => {});
    record.submissions.add(tracked);
    void pending
      .then(
        (disposition) => acknowledge(disposition),
        (error: unknown) => {
          if (!settled) rejectAdmission(error);
          else if (accepted) fail(error);
        },
      )
      .finally(() => {
        record.submissions.delete(tracked);
        finishPreflight();
        publish();
      });
    await admission;
  };

  async function waitForStop() {
    if (record.stopPending) {
      try {
        await record.stopPending;
      } catch {
        // The Stop request reports its own failure; still attempt the selected flush.
      }
    }
  }

  const pending = Promise.resolve().then(async () => {
    await waitForStop();
    // Compaction between turns leaves the agent loop running, so messages can join that run.
    // Compaction after the loop ends must settle before a new prompt starts.
    if (!willRetry && session.isStreaming && !session.agent.state.isStreaming)
      await session.waitForIdle();
    while (
      !closed() &&
      !record.compacting &&
      !record.compactionFlushFailed &&
      record.compactionMessages.length
    ) {
      await waitForStop();
      if (closed() || record.stopping || record.compacting) return;
      if (record.preflightDone) {
        await record.preflightDone;
        continue;
      }
      const message = record.compactionMessages.shift()!;
      try {
        await dispatch(message);
      } catch (error) {
        fail(error, message);
        return;
      }
    }
  });
  record.compactionFlush = pending;
  void pending
    .catch((error: unknown) => fail(error))
    .finally(() => {
      record.compactionFlush = undefined;
      publish();
    });
}
