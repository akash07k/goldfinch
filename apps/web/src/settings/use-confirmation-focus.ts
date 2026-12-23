import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from "react";
import { useRetryFocus } from "./use-retry-focus";

/** Returns lost focus to `opener`, or to `fallback` when the opener can't take it. */
export function focusIfLost(opener: HTMLElement | null, fallback: HTMLElement | null) {
  const focused = document.activeElement;
  if (focused !== document.body && focused?.isConnected) return;
  (opener?.isConnected && !opener.matches(":disabled") ? opener : fallback)?.focus();
}

/** Focuses a confirmation's safe button, then returns focus to the control that opened it. */
export function useConfirmationFocus(
  confirm: unknown,
  open: boolean,
  fallback: RefObject<HTMLElement | null>,
) {
  const safe = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement>(null);
  const wasConfirming = useRef(false);
  // The confirmed action can remove the opener after focus has returned to it.
  const keepFocus = useRetryFocus(() => fallback.current);

  useLayoutEffect(() => {
    if (confirm) safe.current?.focus();
    else if (open && wasConfirming.current) {
      focusIfLost(opener.current, fallback.current);
      if (opener.current && document.activeElement === opener.current) keepFocus(opener.current);
    }
    wasConfirming.current = Boolean(confirm);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Move focus only when these change.
  }, [confirm, open]);

  function onFocusCapture(event: FocusEvent) {
    if (!confirm && event.target instanceof HTMLElement) opener.current = event.target;
  }

  return { safe, onFocusCapture };
}
