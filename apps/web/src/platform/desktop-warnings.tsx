import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../feedback/foreground-announcement";

export function DesktopWarnings({ warnings }: { warnings: string[] }) {
  const region = useRef<HTMLElement>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);
  // A warning that clears and returns is shown again.
  if (dismissed.some((warning) => !warnings.includes(warning)))
    setDismissed(dismissed.filter((warning) => warnings.includes(warning)));
  if (!warnings.length) return null;
  const visible = warnings.filter((warning) => !dismissed.includes(warning));

  function dismiss(warning: string, index: number) {
    flushSync(() => setDismissed((current) => [...current, warning]));
    const buttons = region.current?.querySelectorAll("button");
    (buttons?.[index] ?? buttons?.[index - 1] ?? region.current)?.focus();
    announceForeground("Warning dismissed.");
  }

  // Exposure to the local network stays visible while it lasts.
  const dismissable = visible.filter(
    (warning) => !warning.startsWith("Local network access is enabled."),
  );
  return (
    <section ref={region} aria-label="Desktop warnings" tabIndex={-1}>
      {visible.map((warning) => {
        const position = dismissable.indexOf(warning);
        return (
          <div key={warning}>
            <p id={position < 0 ? undefined : `desktop-warning-${position}`}>{warning}</p>
            {position >= 0 && (
              <Button
                type="button"
                variant="outline"
                aria-describedby={`desktop-warning-${position}`}
                onClick={() => dismiss(warning, position)}
              >
                Dismiss warning
              </Button>
            )}
          </div>
        );
      })}
      {!visible.length && <p>All desktop warnings dismissed.</p>}
    </section>
  );
}
