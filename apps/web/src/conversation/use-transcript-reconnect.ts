import { useEffect, useRef } from "react";
import { announceForeground } from "../feedback/foreground-announcement";
import { useRetryFocus } from "../settings/use-retry-focus";

/**
 * A manual transcript reconnect removes its button and is otherwise silent on success.
 * Returns the click handler for that button.
 */
export function useTranscriptReconnect(error: string) {
  const pending = useRef(false);
  // Runs after rendering, so a conversation that returns with this update can take focus.
  const retryFocus = useRetryFocus(
    () =>
      document.querySelector<HTMLElement>('[aria-label="Conversation transcript"]') ??
      document.getElementById("conversation-draft") ??
      document.querySelector<HTMLElement>('section[aria-labelledby="conversation-title"]'),
  );
  useEffect(() => {
    if (error || !pending.current) return;
    pending.current = false;
    announceForeground("Transcript reconnected.");
  }, [error]);
  return (button: HTMLElement) => {
    pending.current = true;
    retryFocus(button);
  };
}
