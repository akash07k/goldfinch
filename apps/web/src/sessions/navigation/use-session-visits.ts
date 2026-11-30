import { useEffect, useMemo, useState } from "react";
import type { SessionVisit } from "contracts";
import { loadSessionVisits } from "../../conversation/conversation";
import { toastForeground } from "../../feedback/foreground-toast";

export function useSessionVisits(enabled: boolean, sessionFile?: string) {
  const [revision, setRevision] = useState(0);
  const token = useMemo(
    () => ({ enabled, sessionFile, revision }),
    [enabled, sessionFile, revision],
  );
  const [result, setResult] = useState<{
    token: object;
    visits?: SessionVisit[];
    error?: string;
  }>();
  useEffect(() => {
    let active = true;
    if (!enabled)
      return () => {
        active = false;
      };
    void loadSessionVisits().then(
      (next) => {
        if (active) {
          setResult({ token, visits: next });
        }
      },
      (failure: unknown) => {
        if (active) {
          const error = failure instanceof Error ? failure.message : "Unknown error.";
          setResult({
            token,
            error,
          });
          toastForeground(`Cannot load recent sessions: ${error}`, "error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, token]);
  const current = result?.token === token ? result : undefined;
  return {
    visits: current?.visits,
    error: current?.error,
    retry: () => setRevision((value) => value + 1),
  };
}
