export type DeletionFocus = { origin: string; others: string[]; deleted: boolean };

export function visible(element: HTMLElement) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

export function deletionFinalFocus(focus?: DeletionFocus) {
  const ids = focus ? (focus.deleted ? focus.others : [focus.origin, ...focus.others]) : [];
  for (const id of ids) {
    const item = document.getElementById(id);
    if (item && visible(item)) return item;
  }
  const create = document.querySelector<HTMLButtonElement>("#new-session");
  if (create && !create.disabled) return create;
  return document.getElementById("session-connection-recovery");
}
