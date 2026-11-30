import { Button } from "@/components/ui/button";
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
  if (!recalls.review.length) return null;
  return (
    <section aria-label="Queue recall recovery">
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
          <Button
            type="button"
            disabled={disabled}
            onClick={() => {
              retrySave();
              void recalls.resolve(pending, true, true);
            }}
          >
            {recalls.wasApplied(pending.receipt.id) ? "Retry recall" : "Add to draft"}
          </Button>
          {!recalls.wasApplied(pending.receipt.id) && (
            <Button
              type="button"
              disabled={disabled}
              onClick={() => {
                retrySave();
                void recalls.resolve(pending, false);
              }}
            >
              Already in draft
            </Button>
          )}
        </div>
      ))}
      {recalls.error && <p>Cannot confirm recall: {recalls.error}</p>}
    </section>
  );
}
