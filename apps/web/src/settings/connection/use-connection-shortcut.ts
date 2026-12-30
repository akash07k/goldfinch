import { useEffect, type RefObject } from "react";
import { modalOpen } from "../../sessions/session-shortcuts";

export function useConnectionShortcut(
  show: () => void,
  returnFocus: RefObject<HTMLElement | null>,
  trigger: RefObject<HTMLButtonElement | null>,
) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key.toLowerCase() !== "o" ||
        modalOpen()
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      show();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [show, returnFocus, trigger]);
}
