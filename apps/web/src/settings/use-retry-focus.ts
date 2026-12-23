import { useLayoutEffect, useRef } from "react";

/** A Retry button goes away once it succeeds, so move its focus somewhere stable. */
export function useRetryFocus(target: () => HTMLElement | null) {
  const clicked = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const button = clicked.current;
    if (!button || button.isConnected) return;
    clicked.current = null;
    const focused = document.activeElement;
    if (
      !focused ||
      focused === button ||
      focused === document.body ||
      focused.getAttribute("role") === "dialog"
    )
      target()?.focus();
  });
  return (button: HTMLElement) => {
    clicked.current = button;
  };
}
