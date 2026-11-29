import { HttpError } from "../platform/http";
import type { NotificationDraft } from "contracts";

type FrontendNotification = NotificationDraft & { source: "frontend" };
type Queued = { notification: FrontendNotification; backend: string };
const backendMismatch = "Queued notifications belong to a different backend and cannot be sent.";
export type DeliveryState = {
  queued: number;
  sending: boolean;
  overflow: number;
  failed: number;
  uncertain: number;
  message: string;
};

export function createNotificationDelivery(
  backend: () => string,
  canSend: () => boolean,
  send: (notification: FrontendNotification) => Promise<void>,
  limit = 50,
) {
  const queue: Queued[] = [];
  let state: DeliveryState = {
    queued: 0,
    sending: false,
    overflow: 0,
    failed: 0,
    uncertain: 0,
    message: "",
  };
  let connected = false;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<DeliveryState>) => {
    state = { ...state, ...patch, queued: queue.length };
    for (const listener of listeners) listener();
  };

  async function flush() {
    if (state.sending || !connected || !queue.length || !canSend()) return;
    let target: string;
    try {
      target = backend();
    } catch (error) {
      update({ message: error instanceof Error ? error.message : "Invalid backend." });
      return;
    }
    if (queue[0]!.backend !== target) {
      update({ message: backendMismatch });
      return;
    }
    const item = queue.shift()!;
    update({ sending: true, message: state.message === backendMismatch ? "" : state.message });
    try {
      await send(item.notification);
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        update({
          failed: state.failed + 1,
          message: `Notification not saved: ${error.message}`,
        });
      } else {
        update({
          uncertain: state.uncertain + 1,
          message: `A notification's save result is uncertain; it will not be retried.${
            error instanceof Error ? ` ${error.message}` : ""
          }`,
        });
      }
    } finally {
      update({ sending: false });
      void flush();
    }
  }

  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setConnected(value: boolean) {
      connected = value;
      if (connected) void flush();
    },
    record(notification: FrontendNotification) {
      if (queue.length >= limit) {
        update({
          overflow: state.overflow + 1,
          message: "Notification queue is full; a notification was not retained.",
        });
        return;
      }
      let target: string;
      try {
        target = backend();
      } catch (error) {
        update({
          failed: state.failed + 1,
          message: error instanceof Error ? error.message : "Invalid backend.",
        });
        return;
      }
      queue.push({ notification, backend: target });
      update({});
      void flush();
    },
  };
}
