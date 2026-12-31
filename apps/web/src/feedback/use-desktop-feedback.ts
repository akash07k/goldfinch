import { useCallback, useEffect, useState, type RefObject } from "react";
import { connectFeedback } from "./feedback-connection";
import { isRemoteMode } from "../platform/http";
import { useDeferredErrorToast } from "./use-deferred-error-toast";
import type { ProgressMuteSnapshot } from "./use-feedback-mute";

export function useDesktopFeedback(
  desktop: "checking" | "available" | "unavailable",
  selectedSessionId: RefObject<string | undefined>,
  progressState: () => ProgressMuteSnapshot,
) {
  const { report, clear } = useDeferredErrorToast();
  const [connection, setConnection] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setError("");
    clear();
    setAttempt((value) => value + 1);
  }, [clear]);

  useEffect(() => {
    if (desktop !== "available") return;
    let active = true;
    let disconnect: (() => void) | undefined;
    void Promise.resolve()
      .then(() => {
        if (active)
          disconnect = connectFeedback(
            (message) => {
              if (!active) return;
              setError(message);
              report(message);
            },
            (id) => {
              if (!active) return;
              setConnection(id);
              if (id) {
                setError("");
                clear();
              }
            },
            () => selectedSessionId.current,
            progressState,
            () => !isRemoteMode(),
          );
      })
      .catch((failure: unknown) => {
        if (active) {
          const message =
            failure instanceof Error ? failure.message : "Desktop feedback is unavailable.";
          setError(message);
          report(message);
        }
      });
    return () => {
      disconnect?.();
      active = false;
    };
  }, [desktop, attempt, report, clear, selectedSessionId, progressState]);

  return { connection, error, retry };
}
