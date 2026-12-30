import type { KeyboardEvent } from "react";

export function activateMenuAccelerator(event: KeyboardEvent<HTMLElement>) {
  if (
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.repeat ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229 ||
    (event.target instanceof Element &&
      event.target.closest('[role="menu"]') !== event.currentTarget) ||
    !/^[a-z]$/i.test(event.key)
  )
    return;
  const item = event.currentTarget.querySelector<HTMLElement>(
    `[role^="menuitem"][data-accelerator="${event.key.toLowerCase()}"]`,
  );
  if (!item || item.getAttribute("aria-disabled") === "true") return;
  event.preventDefault();
  event.stopPropagation();
  item.click();
}
