import { useEffect, useState } from "react";
import { toastForeground } from "../feedback/foreground-toast";
import { desktopStatus } from "./platform";

export function useDesktopStatus(enabled: boolean) {
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    if (error) toastForeground(error, "error");
  }, [error]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    const presented = new Set<string>();
    async function poll() {
      try {
        const warnings = await desktopStatus();
        if (active) {
          for (const warning of presented)
            if (!warnings.includes(warning)) presented.delete(warning);
          for (const warning of warnings)
            if (!presented.has(warning) && toastForeground(warning, "warning"))
              presented.add(warning);
          setWarnings((current) =>
            current.join("\n") === warnings.join("\n") ? current : warnings,
          );
          setError("");
        }
      } catch (failure) {
        if (active)
          setError(failure instanceof Error ? failure.message : "Desktop connection failed.");
      } finally {
        if (active) timer = window.setTimeout(poll, 250);
      }
    }
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [enabled]);

  return { warnings, error };
}
