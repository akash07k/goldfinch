import { useLayoutEffect } from "react";

/** Disabling the focused control drops focus to the page, outside any open dialog. */
export function useKeepFocusOnDisconnect(connected: boolean) {
  useLayoutEffect(() => {
    const control = document.activeElement;
    if (connected || !control?.matches(":disabled")) return;
    const target =
      control.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ??
      document.querySelector<HTMLElement>('section[aria-labelledby="conversation-title"]');
    target?.focus();
  }, [connected]);
}
