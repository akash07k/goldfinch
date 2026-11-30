import { useEffect, useState } from "react";
import { announceForeground } from "../feedback/foreground-announcement";

export function InputCountdown({
  expiresAt,
  visible,
  warningSeconds,
  warned,
}: {
  expiresAt: number;
  visible: boolean;
  warningSeconds: readonly number[];
  warned: Set<number>;
}) {
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
  );
  useEffect(() => {
    let previous = expiresAt - Date.now();
    const timer = window.setInterval(() => {
      const current = expiresAt - Date.now();
      const crossed = warningSeconds.filter(
        (seconds) => previous > seconds * 1000 && current <= seconds * 1000 && !warned.has(seconds),
      );
      for (const seconds of crossed) warned.add(seconds);
      if (current > 0 && crossed.length)
        announceForeground(`${Math.ceil(current / 1000)} seconds remaining.`);
      previous = current;
      setRemaining(Math.max(0, Math.ceil(current / 1000)));
      if (current <= 0) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, warningSeconds, warned]);
  return visible ? <p>{remaining} seconds remaining</p> : null;
}
