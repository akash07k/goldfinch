import { useId } from "react";
import type { ConversationState } from "contracts";

export function QueuedMessages({
  queues,
}: {
  queues: NonNullable<NonNullable<ConversationState["session"]>["queues"]>;
}) {
  const id = useId();
  if (!queues.steering.length && !queues.followUp.length) return null;
  return (
    <section aria-label="Queued messages">
      {queues.steering.length > 0 && (
        <div>
          <p id={`${id}-steering`}>Queued steering</p>
          <ul aria-labelledby={`${id}-steering`}>
            {queues.steering.map((text, index) => (
              <li key={index}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      {queues.followUp.length > 0 && (
        <div>
          <p id={`${id}-follow-up`}>Queued follow-up</p>
          <ul aria-labelledby={`${id}-follow-up`}>
            {queues.followUp.map((text, index) => (
              <li key={index}>{text}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
