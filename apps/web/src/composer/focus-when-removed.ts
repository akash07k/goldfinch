/**
 * A ref for a button or region that can disappear while holding focus: focus moves to the target.
 * Create each ref once, outside render, or React runs the cleanup on every render.
 */
export function focusWhenRemoved(target: () => HTMLElement | null) {
  return (element: HTMLElement | null) => () => {
    if (element?.contains(document.activeElement)) target()?.focus();
  };
}

export const focusMessageBoxWhenRemoved = focusWhenRemoved(() =>
  document.getElementById("conversation-draft"),
);

export const focusConversationWhenRemoved = focusWhenRemoved(() =>
  document.querySelector<HTMLElement>('section[aria-labelledby="conversation-title"]'),
);
