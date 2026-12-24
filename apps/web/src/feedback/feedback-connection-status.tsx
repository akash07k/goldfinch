import { useLayoutEffect, useRef, useState } from "react";
import { toastForeground } from "./foreground-toast";
import { rememberForeground } from "./foreground-history";

export function FeedbackConnectionStatus({
  connected,
  error,
  onRetry,
}: {
  connected: boolean;
  error: string;
  onRetry: () => void;
}) {
  const status = useRef<HTMLParagraphElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const retrying = useRef(false);
  const [retried, setRetried] = useState(false);
  useLayoutEffect(() => {
    if (!retrying.current) return;
    if (error) {
      retrying.current = false;
      if (returnFocus.current && document.hasFocus() && document.activeElement === document.body)
        retryButton.current?.focus();
      returnFocus.current = false;
      return;
    }
    if (!connected) return;
    retrying.current = false;
    const shouldFocus = returnFocus.current;
    returnFocus.current = false;
    if (shouldFocus && document.hasFocus() && document.activeElement === document.body) {
      status.current?.focus();
      // Focus reads the status, so only keep the message for repeat.
      rememberForeground("Desktop feedback reconnected.");
    } else toastForeground("Desktop feedback reconnected.", "success");
  }, [connected, error]);
  return (
    <div>
      {(error || !connected || retried) && (
        <p ref={status} tabIndex={-1}>
          {error || (connected ? "Desktop feedback connected." : "Connecting desktop feedback...")}
        </p>
      )}
      {error && (
        <p>
          Some feedback may already have been announced and will not be replayed automatically. F9
          repeats the latest recorded announcement.
        </p>
      )}
      {error && (
        <button
          ref={retryButton}
          type="button"
          onClick={(event) => {
            returnFocus.current = document.activeElement === event.currentTarget;
            retrying.current = true;
            setRetried(true);
            onRetry();
          }}
        >
          Reconnect desktop feedback
        </button>
      )}
    </div>
  );
}
