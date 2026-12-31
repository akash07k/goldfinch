import { isForeground } from "./foreground-announcement";
import { toastForeground } from "./foreground-toast";
import { errorText as detail } from "../error-text";
import type { ProgressMuteSnapshot } from "./use-feedback-mute";

type Offer = {
  connection: string;
  id: string;
  message: string;
  sessionId: string | null;
  kind?: string;
  foregroundMessage?: string | null;
};

function isId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/u.test(value);
}

function isOffer(value: unknown): value is Offer {
  return (
    typeof value === "object" &&
    value !== null &&
    "connection" in value &&
    isId(value.connection) &&
    "id" in value &&
    isId(value.id) &&
    "message" in value &&
    typeof value.message === "string" &&
    value.message.length > 0 &&
    "sessionId" in value &&
    ((typeof value.sessionId === "string" && value.sessionId.length > 0) ||
      (value.sessionId === null &&
        "kind" in value &&
        (value.kind === "error" || value.kind === "completion"))) &&
    (!("foregroundMessage" in value) ||
      value.foregroundMessage === null ||
      (typeof value.foregroundMessage === "string" && value.foregroundMessage.length > 0))
  );
}

export function connectFeedback(
  report: (message: string) => void,
  onConnection?: (connection: string | null) => void,
  selectedSession?: () => string | undefined,
  progressState?: () => ProgressMuteSnapshot,
  presentInFrontend: () => boolean = () => true,
): () => void {
  const desktop = window.__TAURI__?.core;
  if (!desktop?.Channel) throw new Error("Desktop feedback is unavailable.");
  const core = desktop;
  const channel = new desktop.Channel<unknown>();
  let closed = false;
  let orphanDisconnect = false;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  function checkConnection(connection: string) {
    checkTimer = setTimeout(() => {
      checkTimer = undefined;
      void core
        .invoke<unknown>("plugin:desktop|feedback_connection_active", { connection })
        .then((active) => {
          if (closed) return;
          if (typeof active !== "boolean") throw new Error("Invalid feedback connection status.");
          if (!active) {
            report("Desktop feedback disconnected. Reconnect to restore foreground feedback.");
            close(true);
          } else {
            checkConnection(connection);
          }
        })
        .catch((error: unknown) => {
          if (closed) return;
          report(`Cannot check desktop feedback connection: ${detail(error)}`);
          close();
        });
    }, 1000);
  }
  const connected = core
    .invoke<unknown>("plugin:desktop|feedback_connect", { channel })
    .then((id) => {
      if (!isId(id)) throw new Error("Invalid feedback connection.");
      if (!closed) {
        onConnection?.(id);
        checkConnection(id);
      }
      return id;
    })
    .catch((error: unknown) => {
      if (!closed) {
        closed = true;
        report(`Cannot connect desktop feedback: ${detail(error)}`);
      }
      return undefined;
    });

  function close(alreadyDisconnected = false) {
    if (closed) return;
    closed = true;
    clearTimeout(checkTimer);
    onConnection?.(null);
    void connected.then((connection) => {
      if (connection && !alreadyDisconnected)
        void core
          .invoke("plugin:desktop|feedback_disconnect", { connection })
          .catch((error) => report(`Cannot disconnect desktop feedback: ${detail(error)}`));
    });
  }

  channel.onmessage = (value) => {
    const progressAtOffer = progressState?.();
    void (async () => {
      const connection = await connected;
      if (!connection) {
        if (isOffer(value) && !orphanDisconnect) {
          orphanDisconnect = true;
          await core.invoke("plugin:desktop|feedback_disconnect", {
            connection: value.connection,
          });
        }
        return;
      }
      if (closed) return;
      if (!isOffer(value) || value.connection !== connection)
        throw new Error("Invalid desktop feedback offer.");
      const granted: unknown = await core.invoke("plugin:desktop|feedback_claim", {
        connection,
        delivery: value.id,
      });
      if (typeof granted !== "boolean") throw new Error("Invalid feedback claim.");
      if (!granted || closed) return;
      const currentProgress = progressState?.();
      if (
        value.kind === "thinking" &&
        currentProgress &&
        (currentProgress.muted ||
          currentProgress.revision !== progressAtOffer?.revision ||
          progressAtOffer?.synchronizedConnection !== connection ||
          currentProgress.synchronizedConnection !== connection)
      ) {
        await core.invoke("plugin:desktop|feedback_suppress_progress", {
          connection,
          delivery: value.id,
        });
        return;
      }
      let delivered = false;
      let shortened = false;
      if (presentInFrontend() && isForeground() && value.sessionId === null) {
        delivered = toastForeground(
          value.message,
          value.kind === "error" ? "error" : "info",
          false,
        );
      } else if (
        presentInFrontend() &&
        isForeground() &&
        "ariaNotify" in document &&
        typeof document.ariaNotify === "function"
      ) {
        const foregroundMessage =
          selectedSession?.() === value.sessionId ? value.foregroundMessage : undefined;
        shortened = typeof foregroundMessage === "string";
        document.ariaNotify(foregroundMessage ?? value.message);
        delivered = true;
      }
      await core.invoke("plugin:desktop|feedback_acknowledge", {
        connection,
        delivery: value.id,
        delivered,
        shortened,
      });
    })().catch((error: unknown) => {
      if (!closed) {
        report(`Desktop feedback failed: ${detail(error)}`);
        close();
      } else if (orphanDisconnect) {
        report(`Cannot disconnect desktop feedback: ${detail(error)}`);
      }
    });
  };
  return close;
}
