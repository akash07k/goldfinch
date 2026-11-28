import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { registerDeletionDraft, type DeletionDraftSnapshot } from "./deletion-draft";

export function useDeletionDraftPause(isSwitchPaused: () => boolean) {
  const [paused, setPaused] = useState(false);
  const held = useRef(false);
  const isPaused = useCallback(() => held.current || isSwitchPaused(), [isSwitchPaused]);
  const pause = useCallback(() => {
    if (held.current) throw new Error("Session draft deletion is already in progress.");
    held.current = true;
    setPaused(true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.current = false;
      setPaused(false);
    };
  }, []);
  return { paused, isPaused, pause };
}

export function useDeletionDraftRegistration(
  sessionFile: string,
  pause: () => () => void,
  settle: () => Promise<DeletionDraftSnapshot>,
  localDraft: { discardSaved: () => void },
) {
  const latest = useRef(settle);
  const discardSaved = useRef(localDraft.discardSaved);
  useLayoutEffect(() => {
    latest.current = settle;
    discardSaved.current = localDraft.discardSaved;
  });
  useLayoutEffect(
    () =>
      registerDeletionDraft(sessionFile, {
        pause,
        settle: () => latest.current(),
        discardSaved: () => discardSaved.current(),
      }),
    [pause, sessionFile],
  );
}
