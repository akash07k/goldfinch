import { randomUUID } from "node:crypto";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

type Queue = Pick<AgentSession, "getSteeringMessages" | "getFollowUpMessages" | "clearQueue">;
type Owner = string | null;
type Receipt = {
  id: string;
  steering: string[];
  followUp: string[];
  status: "clearing" | "ready" | "uncertain";
  owner?: Owner;
  claimedBy?: Owner;
};

export function createQueueRecalls(getQueue: (sessionId: string) => Queue, publish: () => void) {
  const pending = new Map<string, Receipt[]>();

  function snapshot(sessionId: string) {
    return (pending.get(sessionId) ?? [])
      .filter((receipt) => receipt.status !== "clearing")
      .map(({ id, steering, followUp, status }) => ({
        id,
        steering: [...steering],
        followUp: [...followUp],
        uncertain: status === "uncertain",
      }));
  }

  function begin(sessionId: string, owner: Owner = null) {
    if (pending.get(sessionId)?.some((receipt) => receipt.status === "uncertain")) {
      throw new Error("The previous queue recall is uncertain; resolve it before clearing again.");
    }
    if (pending.get(sessionId)?.some((receipt) => receipt.status === "clearing")) {
      throw new Error("A queue recall is already in progress.");
    }
    const queue = getQueue(sessionId);
    const receipt: Receipt = {
      id: randomUUID(),
      steering: [],
      followUp: [],
      status: "clearing",
      owner,
    };
    const receipts = pending.get(sessionId) ?? [];
    receipts.push(receipt);
    pending.set(sessionId, receipts);

    return {
      capture() {
        if (receipt.status !== "clearing") throw new Error("Queue recall is already settled.");
        const steering = [...queue.getSteeringMessages()];
        const followUp = [...queue.getFollowUpMessages()];
        if (!steering.length && !followUp.length) return 0;
        receipt.steering.push(...steering);
        receipt.followUp.push(...followUp);
        try {
          queue.clearQueue();
        } catch (error) {
          receipt.status = "uncertain";
          throw error;
        }
        return steering.length + followUp.length;
      },
      finish() {
        if (receipt.status === "clearing") receipt.status = "ready";
        if (!receipt.steering.length && !receipt.followUp.length) {
          const remaining = (pending.get(sessionId) ?? []).filter((entry) => entry !== receipt);
          if (remaining.length) pending.set(sessionId, remaining);
          else pending.delete(sessionId);
        }
        publish();
        return receipt.steering.length || receipt.followUp.length ? receipt.id : undefined;
      },
    };
  }

  function capture(sessionId: string, owner: Owner = null) {
    const batch = begin(sessionId, owner);
    try {
      return batch.capture();
    } finally {
      batch.finish();
    }
  }

  function claim(
    sessionId: string,
    id: string,
    owner: Owner,
    review: boolean,
    isActive: (owner: Owner) => boolean,
  ) {
    const receipt = pending.get(sessionId)?.find((item) => item.id === id);
    if (!receipt || receipt.status === "clearing") return "gone" as const;
    const prior = receipt.claimedBy !== undefined ? receipt.claimedBy : receipt.owner;
    if (prior !== undefined && prior !== owner && isActive(prior)) return "other" as const;
    if (prior !== owner && !review) return "review" as const;
    receipt.claimedBy = owner;
    return "claimed" as const;
  }

  function acknowledge(sessionId: string, id: string, owner: Owner = null) {
    const receipts = pending.get(sessionId);
    if (!receipts) return;
    const receipt = receipts.find((item) => item.id === id);
    if (receipt && (receipt.claimedBy === undefined || receipt.claimedBy !== owner))
      throw new Error("The queue recall is not claimed by this frontend.");
    const remaining = receipts.filter((receipt) => receipt.id !== id);
    if (remaining.length) pending.set(sessionId, remaining);
    else pending.delete(sessionId);
    publish();
  }

  function preserveUncertain(sessionId: string, text: string, mode: "steer" | "followUp") {
    const receipts = pending.get(sessionId) ?? [];
    receipts.push({
      id: randomUUID(),
      steering: mode === "steer" ? [text] : [],
      followUp: mode === "followUp" ? [text] : [],
      status: "uncertain",
    });
    pending.set(sessionId, receipts);
    publish();
  }

  return {
    snapshot,
    begin,
    capture,
    claim,
    acknowledge,
    preserveUncertain,
    hasPending: (sessionId: string) =>
      Boolean(
        pending
          .get(sessionId)
          ?.some((receipt) => receipt.steering.length || receipt.followUp.length),
      ),
  };
}
