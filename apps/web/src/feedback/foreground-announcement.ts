import { rememberForeground, type ForegroundDetails } from "./foreground-history";

export function isForeground() {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function announceForeground(message: string, details?: ForegroundDetails) {
  if (isForeground()) {
    rememberForeground(message, details);
    if ("ariaNotify" in document && typeof document.ariaNotify === "function")
      document.ariaNotify(message);
  }
}

export function repeatForeground(message: string) {
  if (isForeground() && "ariaNotify" in document && typeof document.ariaNotify === "function") {
    document.ariaNotify(message);
  }
}
