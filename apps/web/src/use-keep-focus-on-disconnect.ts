import { useLayoutEffect, useRef } from "react";

/**
 * Disabling the focused control drops focus to the page, outside any open dialog. Focus waits in
 * the dialog or conversation and returns to the control after reconnecting.
 */
export function useKeepFocusOnDisconnect(connected: boolean) {
  const moved = useRef<{ from: HTMLElement; to: HTMLElement }>(undefined);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (connected) {
      const last = moved.current;
      moved.current = undefined;
      // Only if the user has not moved on in the meantime.
      if (last && active === last.to && last.from.isConnected) last.from.focus();
      return;
    }
    if (!(active instanceof HTMLElement) || !active.matches(":disabled")) return;
    const target =
      active.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ??
      document.querySelector<HTMLElement>('section[aria-labelledby="conversation-title"]');
    if (!target) return;
    moved.current = { from: active, to: target };
    target.focus();
  }, [connected]);
}
