import { useCallback, useLayoutEffect, useRef } from "react";
import { modalOpen } from "./sessions/session-shortcuts";

export function useStartupComposerFocus() {
  const moved = useRef(false);
  const finished = useRef(false);

  useLayoutEffect(() => {
    if (
      document.activeElement !== document.body &&
      document.activeElement !== document.documentElement
    )
      moved.current = true;
    function onFocus(event: FocusEvent) {
      if (event.target !== document.body && event.target !== document.documentElement)
        moved.current = true;
    }
    document.addEventListener("focusin", onFocus, true);
    return () => document.removeEventListener("focusin", onFocus, true);
  }, []);

  return useCallback((pendingInput: boolean) => {
    if (finished.current) return;
    const composer = document.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!composer || composer.readOnly || composer.disabled) return;
    finished.current = true;
    if (
      moved.current ||
      pendingInput ||
      modalOpen() ||
      (document.activeElement !== document.body &&
        document.activeElement !== document.documentElement)
    )
      return;
    composer.focus();
  }, []);
}
