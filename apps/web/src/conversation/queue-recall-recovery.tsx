import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../feedback/foreground-announcement";
import type { useQueueRecalls } from "./use-queue-recalls";

export function QueueRecallRecovery({
  recalls,
  disabled,
  retrySave,
}: {
  recalls: ReturnType<typeof useQueueRecalls>;
  disabled: boolean;
  retrySave: () => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  if (!recalls.review.length) return null;

  async function resolve(
    pending: (typeof recalls.review)[number],
    addToDraft: boolean,
  ): Promise<void> {
    retrySave();
    if (!(await recalls.resolve(pending, addToDraft, addToDraft))) return;
    // Restoring already announces what it did.
    if (!addToDraft) announceForeground("Queue recall cleared. The draft was not changed.");
    // The used button is removed with its receipt, so move focus to the draft.
    const focused = document.activeElement;
    if (focused === document.body || sectionRef.current?.contains(focused)) {
      document.getElementById("conversation-draft")?.focus();
    }
  }

  return (
    <section ref={sectionRef} aria-label="Queue recall recovery">
      <p>These messages may already be in your draft. Review them before restoring.</p>
      <p>Another frontend may be recovering them. Only recover them here if it cannot.</p>
      {recalls.review.map((pending) => (
        <div key={pending.receipt.id}>
          {pending.receipt.uncertain && (
            <p>Clearing was uncertain; these messages may still be queued or delivered.</p>
          )}
          <ul>
            {[...pending.receipt.steering, ...pending.receipt.followUp].map((message, index) => (
              <li key={index}>{message || "(Message without text)"}</li>
            ))}
          </ul>
          <Button type="button" disabled={disabled} onClick={() => void resolve(pending, true)}>
            {recalls.wasApplied(pending.receipt.id) ? "Retry recall" : "Add to draft"}
          </Button>
          {!recalls.wasApplied(pending.receipt.id) && (
            <Button type="button" disabled={disabled} onClick={() => void resolve(pending, false)}>
              Already in draft
            </Button>
          )}
        </div>
      ))}
      {recalls.error && <p>Cannot confirm recall: {recalls.error}</p>}
    </section>
  );
}
