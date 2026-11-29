import {
  validateNotificationHistory,
  validatePendingNotifications,
  type NotificationDraft,
} from "contracts";
import { apiUrl, captureRequestOwner, postJson, requestJson } from "../platform/http";
import { createNotificationDelivery } from "./notification-delivery";

const path = "/api/notifications";
type NotificationEvent = "change" | "pending-change" | "error";
const listeners = new Set<(event: NotificationEvent) => void>();

export function notificationTarget() {
  return apiUrl(path);
}

export function publishNotificationEvent(event: NotificationEvent) {
  for (const listener of listeners) listener(event);
}

export function subscribeNotificationEvents(listener: (event: NotificationEvent) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function loadNotifications() {
  return validateNotificationHistory(await requestJson(path, "Cannot read notification history"));
}

export async function loadPendingNotifications() {
  return validatePendingNotifications(
    await requestJson(`${path}/pending`, "Cannot read pending inputs"),
  );
}

export async function loadNotificationStatus() {
  const result = await requestJson(`${path}/status`, "Cannot read notification status");
  if (
    typeof result !== "object" ||
    result === null ||
    !("writeFailures" in result) ||
    typeof result.writeFailures !== "number" ||
    !Number.isSafeInteger(result.writeFailures) ||
    result.writeFailures < 0
  )
    throw new Error("Invalid notification status response.");
  return result.writeFailures;
}

async function clearNotifications(action: { type: "remove"; value: string } | { type: "clear" }) {
  const result = await requestJson(path, "Cannot clear notification", postJson(action));
  if (typeof result !== "object" || result === null || !("ok" in result) || result.ok !== true)
    throw new Error("Invalid notification removal response.");
}

export async function removeNotification(id: string) {
  await clearNotifications({ type: "remove", value: id });
}

export async function clearAllNotifications() {
  await clearNotifications({ type: "clear" });
}

export const notificationDelivery = createNotificationDelivery(
  () => apiUrl(path),
  () => captureRequestOwner()(),
  async (value) => {
    const result = await requestJson(
      path,
      "Cannot save notification",
      postJson({ type: "append", value }),
    );
    const [entry] = validateNotificationHistory({ entries: [result] }).entries;
    if (
      !entry ||
      entry.source !== value.source ||
      entry.kind !== value.kind ||
      entry.message !== value.message ||
      entry.sessionId !== value.sessionId
    )
      throw new Error("The notification acknowledgment did not match the request.");
  },
);

export function recordFrontendNotification(
  kind: NotificationDraft["kind"],
  message: string,
  sessionId?: string,
) {
  notificationDelivery.record({
    source: "frontend",
    kind,
    message,
    ...(sessionId && { sessionId }),
  });
}
