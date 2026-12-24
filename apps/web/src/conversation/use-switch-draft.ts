import { useCallback, useRef } from "react";
import { sessionPathKey } from "../sessions/session-path";

export const switchBlocked = "Cannot switch conversations. Save the draft and try again.";

export function useSwitchDraft() {
  const switchDraft = useRef<{
    paused: boolean;
    flush?: () => Promise<void>;
    bySession: Map<string, { flush: () => Promise<void>; settle: () => Promise<void> }>;
  }>({ paused: false, bySession: new Map() });
  const flushDraft = useCallback(async () => {
    await switchDraft.current.flush?.();
  }, []);
  const flushTargetDraft = useCallback(async (sessionFile?: string) => {
    const control = switchDraft.current;
    const target = sessionFile && control.bySession.get(sessionPathKey(sessionFile));
    if (target && target.flush !== control.flush) await target.flush();
  }, []);
  const settleDraft = useCallback(async (sessionFile: string) => {
    await switchDraft.current.bySession.get(sessionPathKey(sessionFile))?.settle();
  }, []);
  const isDraftMounted = useCallback(
    (sessionFile: string) => switchDraft.current.bySession.has(sessionPathKey(sessionFile)),
    [],
  );
  const isSwitchPaused = useCallback(() => switchDraft.current.paused, []);
  const setSwitchPaused = useCallback((paused: boolean) => {
    switchDraft.current.paused = paused;
  }, []);
  const registerSwitchDraft = useCallback(
    (
      flush: () => Promise<void>,
      sessionFile: string,
      active: boolean,
      settle: () => Promise<void>,
    ) => {
      const control = switchDraft.current;
      const key = sessionPathKey(sessionFile);
      control.bySession.set(key, { flush, settle });
      if (active) control.flush = flush;
      return () => {
        if (control.flush === flush) control.flush = undefined;
        if (control.bySession.get(key)?.flush === flush) control.bySession.delete(key);
      };
    },
    [],
  );
  return {
    flushDraft,
    flushTargetDraft,
    isDraftMounted,
    isSwitchPaused,
    registerSwitchDraft,
    setSwitchPaused,
    settleDraft,
  };
}
