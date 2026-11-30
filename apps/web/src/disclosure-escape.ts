import type { KeyboardEvent } from "react";
import { modalOpen } from "./sessions/session-shortcuts";

export function closeDisclosureOnEscape(
  event: KeyboardEvent,
  open: boolean,
  trigger: HTMLElement | null,
  close: () => void,
) {
  if (
    !open ||
    !trigger ||
    event.defaultPrevented ||
    event.key !== "Escape" ||
    event.shiftKey ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.nativeEvent.isComposing ||
    modalOpen()
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  close();
  trigger.focus();
}
