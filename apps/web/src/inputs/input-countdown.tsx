import { useEffect, useRef, useState } from "react";
import { announceForeground, isForeground } from "../feedback/foreground-announcement";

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
  const missed = useRef(new Set<number>());
  const timing = useRef<{ expiresAt: number; previous: number }>(undefined);
  useEffect(() => {
    if (!timing.current || timing.current.expiresAt !== expiresAt) {
      timing.current = { expiresAt, previous: expiresAt - Date.now() };
      missed.current.clear();
    }
    const state = timing.current;
    function update() {
      const current = expiresAt - Date.now();
      const crossed = warningSeconds.filter(
        (seconds) =>
          state.previous > seconds * 1000 && current <= seconds * 1000 && !warned.has(seconds),
      );
      for (const seconds of crossed) warned.add(seconds);
      if (current <= 0) missed.current.clear();
      else if (isForeground()) {
        const shouldAnnounce =
          crossed.length > 0 || warningSeconds.some((seconds) => missed.current.has(seconds));
        missed.current.clear();
        if (shouldAnnounce) announceForeground(`${Math.ceil(current / 1000)} seconds remaining.`);
      } else {
        for (const seconds of crossed) missed.current.add(seconds);
      }
      state.previous = current;
      setRemaining(Math.max(0, Math.ceil(current / 1000)));
      if (current <= 0) window.clearInterval(timer);
    }
    const timer = window.setInterval(update, 1000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [expiresAt, warningSeconds, warned]);
  return visible ? <p>{remaining} seconds remaining</p> : null;
}
