import { sessionPathKey } from "../../session-path";

export type DeletionFocus = { origin: string; others: string[]; deleted: boolean };

export function visible(element: HTMLElement) {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

export function captureDeletionFocus(
  tree: HTMLElement | null,
  sessionFile: string,
  origin: string,
) {
  const items = [...(tree?.querySelectorAll<HTMLElement>("[data-session-file]") ?? [])].filter(
    visible,
  );
  const index = items.findIndex((item) => item.id === origin);
  const others =
    index < 0 ? items : [...items.slice(index + 1), ...items.slice(0, index).reverse()];
  return {
    origin,
    others: others
      .filter(
        (item) => sessionPathKey(item.dataset.sessionFile ?? "") !== sessionPathKey(sessionFile),
      )
      .map((item) => item.id),
    deleted: false,
  };
}

export function deletionFinalFocus(focus?: DeletionFocus) {
  const ids = focus ? (focus.deleted ? focus.others : [focus.origin, ...focus.others]) : [];
  for (const id of ids) {
    const item = document.getElementById(id);
    if (item && visible(item)) return item;
  }
  const create = document.querySelector<HTMLButtonElement>("#new-session");
  if (create && visible(create) && create.getAttribute("aria-disabled") !== "true") return create;
  const disclosure = document.getElementById("sessions-disclosure");
  if (disclosure && visible(disclosure)) return disclosure;
  return document.getElementById("session-connection-recovery");
}
