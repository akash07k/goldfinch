import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { initializeForegroundHistory } from "./foreground-history";
import { toastForeground } from "./foreground-toast";
import { onForegroundSequenceUnavailable } from "./foreground-sequence";

export function ForegroundSequenceRecovery({ failed }: { failed: boolean }) {
  const [unavailable, setUnavailable] = useState(failed);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => onForegroundSequenceUnavailable(() => setUnavailable(true)), []);
  if (!unavailable) return null;
  return (
    <Button
      type="button"
      variant="outline"
      disabled={retrying}
      focusableWhenDisabled={retrying}
      onClick={(event) => {
        const button = event.currentTarget;
        const restoreFocus = document.activeElement === button;
        setRetrying(true);
        void initializeForegroundHistory()
          .then(
            () => {
              if (restoreFocus && document.hasFocus() && document.activeElement === button)
                document.getElementById("notifications-trigger")?.focus();
              setUnavailable(false);
              toastForeground("Announcement history restored.", "success");
            },
            () => setUnavailable(true),
          )
          .finally(() => setRetrying(false));
      }}
    >
      {retrying ? "Retrying announcement history…" : "Retry announcement history"}
    </Button>
  );
}
