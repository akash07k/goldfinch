export function handleActionShortcut(event: KeyboardEvent, scope: Element) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !["b", "s", "c"].includes(event.key.toLowerCase()) ||
    !(event.target instanceof Element) ||
    event.target.closest('[role="menu"]')
  )
    return false;
  const shortcut = `Alt+${event.key.toUpperCase()}`;
  const buttons = [
    ...scope.querySelectorAll<HTMLButtonElement>("button[aria-keyshortcuts]"),
  ].filter(
    (button) =>
      button.getAttribute("aria-keyshortcuts")?.split(" ").includes(shortcut) &&
      !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" &&
      !button.closest('[hidden], [inert], [aria-hidden="true"], [data-closed]'),
  );
  if (buttons.length !== 1) return false;
  event.preventDefault();
  if (!event.repeat) buttons[0]?.click();
  return true;
}
