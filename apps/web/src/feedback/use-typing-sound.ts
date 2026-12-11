import { useEffect, useLayoutEffect, useRef } from "react";
const maximum = 18_446_744_073_709_551_615n;
let sequence = 0n;

function nextSequence() {
  if (sequence === maximum) throw new Error("Generation sound sequence exhausted.");
  sequence += 1n;
  return sequence.toString();
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useTypingSound(
  connection: string | null | undefined,
  sessionId: string | undefined,
  enabled: boolean,
  theme: string,
  pauseMs: number | undefined,
  report: (message: string) => void,
) {
  const latest = useRef({ connection, sessionId, report, sequence: "" });
  const mounted = useRef(false);
  useLayoutEffect(() => {
    latest.current = { ...latest.current, connection, sessionId, report };
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!connection || !sessionId || !enabled) return;
    const desktop = window.__TAURI__?.core;
    if (!desktop) {
      report("Desktop generation sound is unavailable.");
      return;
    }
    const core = desktop;
    let active = true;
    function update(play: boolean) {
      let id: string;
      try {
        id = nextSequence();
      } catch (error) {
        report(`Cannot update generation sound: ${errorText(error)}`);
        return;
      }
      latest.current.sequence = id;
      void core
        .invoke("plugin:desktop|feedback_typing", {
          connection,
          sequence: id,
          theme: play ? theme : null,
          pauseMs,
        })
        .catch((error: unknown) => {
          const message = `Cannot ${play ? "play" : "stop"} generation sound: ${errorText(error)}`;
          if (
            active ||
            (!play &&
              mounted.current &&
              latest.current.connection === connection &&
              latest.current.sessionId === sessionId &&
              latest.current.sequence === id)
          )
            latest.current.report(message);
          else console.error(message);
        });
    }
    update(true);
    return () => {
      update(false);
      active = false;
    };
  }, [connection, sessionId, enabled, theme, pauseMs, report]);
}
