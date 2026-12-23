/**
 * A ref for a button that can disappear while focused: its focus moves to the target.
 * Create each ref once, outside render, or React runs the cleanup on every render.
 */
function focusWhenRemoved(target: () => HTMLElement | null) {
  return (button: HTMLElement | null) => () => {
    if (button === document.activeElement) target()?.focus();
  };
}

export const focusMessageBoxWhenRemoved = focusWhenRemoved(() =>
  document.getElementById("conversation-draft"),
);

export const focusConversationWhenRemoved = focusWhenRemoved(() =>
  document.querySelector<HTMLElement>('section[aria-labelledby="conversation-title"]'),
);
