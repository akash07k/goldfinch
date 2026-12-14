import { rememberForeground, type ForegroundDetails } from "./foreground-history";

export function isForeground() {
  return document.visibilityState === "visible" && document.hasFocus();
}

function deliverForeground(message: string) {
  if ("ariaNotify" in document && typeof document.ariaNotify === "function") {
    document.ariaNotify(message);
    return;
  }
  const dialogs = document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"][data-open]');
  const dialog = Array.from(dialogs).findLast(
    (element) => !element.closest('[aria-hidden="true"], [inert]'),
  );
  const region = dialog
    ? dialog.querySelector('[data-foreground-announcer="dialog"]')
    : document.querySelector('[data-foreground-announcer="root"]');
  if (!region) {
    console.error("Foreground announcement fallback is unavailable.");
    return;
  }
  region.replaceChildren(document.createTextNode(message));
}

export function announceForeground(message: string, details?: ForegroundDetails) {
  if (isForeground()) {
    rememberForeground(message, details);
    deliverForeground(message);
  }
}

export function repeatForeground(message: string) {
  if (isForeground()) deliverForeground(message);
}
