import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import { freshHandoff } from "./handoff-fresh";
import { liveHandoff } from "./handoff-live";
import { assertRetainedHistory } from "../../sessions/manager";
import { trackRuntimeOperation, type ConversationRuntime } from "../lifecycle/conversation-runtime";
import { settleConversation } from "../lifecycle/conversation-settle";

type Writer = { kind: "live" } | { kind: "fresh"; provider: string; id: string };

export function conversationHandoff(
  retained: Map<string, ConversationRuntime>,
  assertAdmission: () => void,
  publish: () => void,
  hasPendingRecall: (sessionId: string) => boolean,
) {
  function startHandoff(sessionId: string, writer: Writer, instructions: string) {
    assertAdmission();
    const record = retained.get(sessionId);
    if (
      !record?.session ||
      record.status !== "ready" ||
      record.release ||
      record.manager.getSessionId() !== sessionId
    )
      throw new Error("The conversation is no longer selected or ready.");
    if (record.handoff || record.navigating || record.reloading || record.stopping)
      throw new Error("Wait for the conversation to settle.");
    if (hasPendingRecall(sessionId)) throw new Error("Resolve recalled messages before handoff.");
    const session = record.session;
    const handoff = {
      controller: new AbortController(),
      kind: writer.kind,
      phase: "waiting" as "waiting" | "writing",
    };
    const valid = () => {
      assertAdmission();
      if (
        retained.get(sessionId) !== record ||
        record.status !== "ready" ||
        record.session !== session ||
        record.release ||
        record.stopping
      )
        throw new Error("The source conversation changed during handoff.");
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    };
    valid();
    record.handoff = handoff;
    record.navigating = true;
    publish();
    let locked = true;
    return trackRuntimeOperation(
      record,
      Promise.resolve().then(async () => {
        try {
          await settleConversation(record, valid, () => hasPendingRecall(sessionId), {
            pendingMessage: "Resolve pending messages before handoff.",
            signal: handoff.controller.signal,
          });
          valid();
          const model = session.model;
          if (!model) throw new Error("The source model is unavailable. Choose a model first.");
          const sourceSelection = {
            provider: model.provider,
            id: model.id,
            thinkingLevel: session.thinkingLevel,
          };
          if (
            !record.manager
              .getBranch()
              .some(
                (entry) =>
                  entry.type === "message" &&
                  (entry.message.role === "user" || entry.message.role === "assistant"),
              )
          )
            throw new Error("There is no conversation to hand off.");
          handoff.phase = "writing";
          const pending =
            writer.kind === "live"
              ? liveHandoff(session, instructions, handoff.controller.signal)
              : freshHandoff(session, writer, instructions, handoff.controller.signal);
          if (writer.kind === "fresh") {
            record.navigating = false;
            locked = false;
            publish();
          }
          const result = await pending;
          return {
            sessionId,
            ...result,
            truncated: "truncated" in result ? result.truncated : false,
            sourceSelection,
          };
        } finally {
          if (locked) record.navigating = false;
          if (record.handoff === handoff) record.handoff = undefined;
          publish();
        }
      }),
    );
  }

  async function cancelHandoff(sessionId: string) {
    const record = retained.get(sessionId);
    const handoff = record?.handoff;
    if (!record || !handoff) throw new Error("No handoff is in progress.");
    handoff.controller.abort();
    if (handoff.kind === "live" && handoff.phase === "writing") {
      record.inputs.cancelAll();
      const interruption = await Promise.allSettled([
        Promise.resolve().then(() => record.questions?.interruptAll()),
      ]);
      const abort = await Promise.allSettled([record.session?.abort()]);
      const failures = [...interruption, ...abort].flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Cannot cancel handoff");
    }
  }

  return { startHandoff, cancelHandoff };
}
