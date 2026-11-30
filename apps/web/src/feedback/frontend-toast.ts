import { recordFrontendNotification } from "../notifications/notification-client";
import { toastForeground } from "./foreground-toast";

export function toastFrontend(title: string, type: "success" | "info" | "warning" | "error") {
  recordFrontendNotification(type, title);
  return toastForeground(title, type);
}
