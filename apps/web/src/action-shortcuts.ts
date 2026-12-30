import type { KeyboardEvent as ReactKeyboardEvent } from "react";

// Enter in a single-line field presses its button. Focus moves there first, so it is not lost when
// the field is disabled while the action runs.
export function pressOnEnter(event: ReactKeyboardEvent, button: HTMLButtonElement | null) {
  if (
    event.key !== "Enter" ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  )
    return;
  event.preventDefault();
  if (event.repeat || !button || button.disabled) return;
  if (button.getAttribute("aria-disabled") === "true") return;
  button.focus();
  button.click();
}

export function actionButtons(scope: Element, shortcut: string) {
  return [...scope.querySelectorAll<HTMLButtonElement>("button[aria-keyshortcuts]")].filter(
    (button) =>
      button.getAttribute("aria-keyshortcuts")?.split(" ").includes(shortcut) &&
      !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" &&
      !button.closest('[hidden], [inert], [aria-hidden="true"], [data-closed]'),
  );
}

export function handleActionShortcut(event: KeyboardEvent, scope: Element) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.getModifierState("AltGraph") ||
    !["b", "s", "c", "t", "d", "o", "e", "p", "h"].includes(event.key.toLowerCase()) ||
    !(event.target instanceof Element) ||
    event.target.closest('[role="menu"]')
  )
    return false;
  const buttons = actionButtons(scope, `Alt+${event.key.toUpperCase()}`);
  if (buttons.length !== 1) return false;
  event.preventDefault();
  if (!event.repeat) {
    // As for Enter: fields disabled by the action must not take focus with them.
    buttons[0]?.focus();
    buttons[0]?.click();
  }
  return true;
}
