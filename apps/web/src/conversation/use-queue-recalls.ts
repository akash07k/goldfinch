import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ConversationState } from "contracts";
import { acknowledgeQueueRecall, claimQueueRecall, recallConversationQueues } from "./conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { captureRequestOwner } from "../platform/http";
import { isQuitDraftPaused } from "../platform/quit-draft";

type Session = NonNullable<ConversationState["session"]>;
type Receipt = NonNullable<Session["recalls"]>[number];
type Pending = { sessionId: string; receipt: Receipt };
type Waiter = { resolve: () => void; reject: (error: Error) => void };

export function useQueueRecallRequest({
  active,
  activeRef,
  connected,
  editable,
  isSwitchPaused,
  mounted,
  session,
}: {
  active: boolean;
  activeRef: RefObject<boolean>;
  connected: boolean;
  editable: boolean;
  isSwitchPaused: () => boolean;
  mounted: RefObject<boolean>;
  session: ConversationState["session"];
}) {
  const [recalling, setRecalling] = useState(false);
  const [recallError, setRecallError] = useState("");
  const recallRequested = useRef(false);
  const recall = useCallback(async () => {
    if (recallRequested.current) return;
    if (
      !active ||
      !editable ||
      !connected ||
      !session ||
      session.status !== "ready" ||
      isQuitDraftPaused() ||
      isSwitchPaused()
    ) {
      announceForeground("Queue recall is unavailable.");
      return;
    }
    recallRequested.current = true;
    setRecalling(true);
    setRecallError("");
    try {
      const count = await recallConversationQueues(session.sessionId);
      if (count === 0 && activeRef.current) announceForeground("No queued messages to recall.");
    } catch (failure) {
      const message = `${
        failure instanceof Error ? failure.message : "Cannot recall queued messages."
      } Check the queue and draft before retrying.`;
      if (!mounted.current) return;
      setRecallError(message);
      toastForeground(`Cannot recall: ${message}`, "error");
    } finally {
      recallRequested.current = false;
      if (mounted.current) setRecalling(false);
    }
  }, [active, activeRef, connected, editable, isSwitchPaused, mounted, session]);

  return { recall, recalling, recallError, recallRequested };
}

export function useQueueRecalls(
  session: ConversationState["session"],
  paused: boolean,
  restore: (receipt: Receipt, confirmed: boolean) => Promise<void>,
  flush: () => Promise<void>,
) {
  const [review, setReview] = useState<Pending[]>([]);
  const [error, setError] = useState("");
  const currentSession = useRef<string>(undefined);
  const seen = useRef(new Set<string>());
  const applied = useRef(new Set<string>());
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(true);
  const availability = useRef({ sessionId: session?.sessionId, paused });
  const visible = useRef(new Set(session?.recalls?.map((receipt) => receipt.id)));
  const outcomes = useRef(new Map<string, Error | true>());
  const waiters = useRef(new Map<string, Set<Waiter>>());

  const finishWaiting = useCallback((id: string, outcome: Error | true) => {
    outcomes.current.set(id, outcome);
    for (const waiter of waiters.current.get(id) ?? []) {
      if (outcome === true) waiter.resolve();
      else waiter.reject(outcome);
    }
    waiters.current.delete(id);
  }, []);

  useLayoutEffect(() => {
    const previous = availability.current;
    availability.current = { sessionId: session?.sessionId, paused };
    visible.current = new Set(session?.recalls?.map((receipt) => receipt.id));
    if (paused || previous.sessionId !== session?.sessionId) {
      for (const waiting of waiters.current.values()) {
        for (const waiter of waiting) {
          waiter.reject(new Error("Queue recall is unavailable or the session changed."));
        }
      }
      waiters.current.clear();
    }
  }, [paused, session]);

  useEffect(() => {
    mounted.current = true;
    const pending = waiters.current;
    return () => {
      mounted.current = false;
      for (const waiting of pending.values()) {
        for (const waiter of waiting) waiter.reject(new Error("Queue recall is unavailable."));
      }
      pending.clear();
    };
  }, []);

  const settle = useCallback(
    async (pending: Pending, addToDraft: boolean, confirmed = false, explicitReview = true) => {
      const { sessionId, receipt } = pending;
      if (inFlight.current.has(receipt.id)) return;
      inFlight.current.add(receipt.id);
      let flushing = false;
      let claimedElsewhere = false;
      const ownerIsCurrent = captureRequestOwner();
      const assertAvailable = () => {
        if (
          !mounted.current ||
          !ownerIsCurrent() ||
          availability.current.paused ||
          availability.current.sessionId !== sessionId
        ) {
          throw new Error("Queue recall was interrupted; review its recovery before continuing.");
        }
      };
      try {
        const status = await claimQueueRecall(sessionId, receipt.id, explicitReview);
        assertAvailable();
        if (status !== "claimed") {
          claimedElsewhere = status === "other";
          const message =
            status === "other"
              ? "Another frontend is handling this queue recall."
              : status === "review"
                ? "Review the queue recall before recovering it."
                : "This queue recall is no longer available.";
          throw new Error(message);
        }
        if (addToDraft && !applied.current.has(receipt.id)) {
          await restore(receipt, confirmed);
          applied.current.add(receipt.id);
        }
        assertAvailable();
        flushing = true;
        await flush();
        flushing = false;
        assertAvailable();
        await acknowledgeQueueRecall(sessionId, receipt.id);
        finishWaiting(receipt.id, true);
        if (mounted.current) {
          setReview((items) => items.filter((item) => item.receipt.id !== receipt.id));
          setError("");
        }
        return true;
      } catch (failure) {
        const error =
          failure instanceof Error ? failure : new Error("Cannot save recalled messages.");
        finishWaiting(receipt.id, error);
        if (mounted.current) {
          if (availability.current.sessionId === sessionId && visible.current.has(receipt.id))
            setReview((items) =>
              items.some((item) => item.receipt.id === receipt.id) ? items : [...items, pending],
            );
          setError(error.message);
          if (!flushing && (explicitReview || !claimedElsewhere))
            toastForeground(`Cannot confirm recall: ${error.message}`, "error");
        }
      } finally {
        inFlight.current.delete(receipt.id);
      }
    },
    [finishWaiting, flush, restore],
  );

  useEffect(() => {
    if (!session || paused) return;
    const receipts = session.recalls ?? [];
    if (currentSession.current !== session.sessionId) {
      currentSession.current = session.sessionId;
      seen.current.clear();
      const existing = receipts.map((receipt) => ({ sessionId: session.sessionId, receipt }));
      for (const { receipt } of existing) {
        seen.current.add(receipt.id);
        finishWaiting(receipt.id, new Error("Review the existing queue recall before navigating."));
      }
      setReview(existing);
      return;
    }
    // oxlint-disable-next-line react/set-state-in-effect
    setReview((items) =>
      items.filter((item) => receipts.some((receipt) => receipt.id === item.receipt.id)),
    );
    for (const receipt of receipts) {
      if (seen.current.has(receipt.id)) continue;
      seen.current.add(receipt.id);
      const pending = { sessionId: session.sessionId, receipt };
      if (receipt.uncertain) {
        finishWaiting(
          receipt.id,
          new Error("Queue recall is uncertain; review it before navigating."),
        );
        // The external queue state can arrive independently of any UI action.
        // oxlint-disable-next-line react/set-state-in-effect
        setReview((items) => [...items, pending]);
      } else void settle(pending, true, false, false);
    }
  }, [finishWaiting, paused, session, settle]);

  const waitForReceipt = useCallback((sessionId: string, id: string) => {
    if (availability.current.paused || availability.current.sessionId !== sessionId) {
      return Promise.reject(new Error("Queue recall is unavailable or the session changed."));
    }
    const outcome = outcomes.current.get(id);
    if (outcome === true) return Promise.resolve();
    if (outcome) return Promise.reject(outcome);
    return new Promise<void>((resolve, reject) => {
      const waiting = waiters.current.get(id) ?? new Set<Waiter>();
      waiting.add({ resolve, reject });
      waiters.current.set(id, waiting);
    });
  }, []);

  return {
    review,
    error,
    isSettling: () => inFlight.current.size > 0,
    resolve: settle,
    wasApplied: (id: string) => applied.current.has(id),
    waitForReceipt,
  };
}
