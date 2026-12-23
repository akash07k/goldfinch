/** True for a disabled native control and for a disabled button that can still take focus. */
export function unavailable(element: Element | null | undefined) {
  if (!element) return undefined;
  return element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";
}
