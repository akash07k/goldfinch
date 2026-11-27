export function isUnhandledEscape(event: KeyboardEvent) {
  return (
    event.key === "Escape" &&
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}

export function cancelIgnoredEscape(details: {
  event: KeyboardEvent;
  cancel: () => void;
  allowPropagation: () => void;
}) {
  if (isUnhandledEscape(details.event)) return false;
  details.cancel();
  details.allowPropagation();
  return true;
}
