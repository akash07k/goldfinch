import {
  validateDebugActionResult,
  validateConversationEvent,
  validateFoundationStateEvent,
  validateSessionDiscovery,
  validateSettings,
  type ComposerSendKey,
  type ComposerBusySend,
  type QuestionPresentation,
  type ComposerEditLatestKey,
  type ConversationEvent,
  type FoundationStateEvent,
  type NavigationAction,
  type SessionDiscovery,
} from "contracts";
import { apiUrl, isRemoteMode, postJson, requestJson } from "./http";
import { connectRemoteController } from "./connection/remote-controller";
import { setBackendPathStyle } from "../sessions/session-path";
import { publishNotificationEvent } from "../notifications/notification-client";
import { publishQuestionRecoveryChange } from "../questions/question-recovery-events";

export type Connection = "connecting" | "connected" | "reconnecting";

export function subscribeFoundation(
  onState: (state: FoundationStateEvent) => void,
  onConnection: (connection: Connection, reason?: string) => void,
  onError: (message: string) => void,
  onConversation?: (event: ConversationEvent) => void,
  onInvalidConversation?: () => void,
  onDiscovery?: (event: SessionDiscovery) => void,
  onInvalidDiscovery?: () => void,
  getSelectedSessionId?: () => string | undefined,
) {
  let source: EventSource | undefined;
  let remote: ReturnType<typeof connectRemoteController> | undefined;
  let wasConnected = false;
  let streamTimer: ReturnType<typeof setTimeout> | undefined;

  function connect(id?: string) {
    const query = new URLSearchParams();
    if (onDiscovery) query.set("discovery", "1");
    if (id) query.set("controller", id);
    const selected = id && getSelectedSessionId?.();
    if (selected) query.set("session", selected);
    const suffix = query.size ? `?${query}` : "";
    const url = apiUrl(`/api/events${suffix}`);
    const current = id ? new EventSource(url, { withCredentials: true }) : new EventSource(url);
    source = current;
    let foundationReady = false;
    function received() {
      if (source !== current) return false;
      if (id) {
        clearTimeout(streamTimer);
        streamTimer = setTimeout(
          () => remote?.disconnected("The remote event stream stopped responding."),
          30_000,
        );
      }
      return true;
    }
    received();
    current.addEventListener("open", () => {
      if (!received()) return;
      foundationReady = false;
      onConnection("connecting");
    });
    current.addEventListener("foundation-state", (event) => {
      if (!received()) return;
      try {
        const state = validateFoundationStateEvent(JSON.parse(event.data));
        if (isRemoteMode() && !state.pathStyle) {
          foundationReady = false;
          onConnection("connecting");
          remote?.disconnected(
            "The backend did not report its path rules. Use matching Goldfinch builds.",
          );
          return;
        }
        setBackendPathStyle(state.pathStyle ?? "windows");
        onState(state);
        foundationReady = true;
        wasConnected = true;
        onConnection("connected");
      } catch {
        foundationReady = false;
        onConnection("connecting");
        onError("Received invalid application state.");
      }
    });
    if (onConversation) {
      for (const name of [
        "conversation-state",
        "conversation-event",
        "conversation-context-usage",
        "conversation-feedback",
        "conversation-notice",
      ]) {
        current.addEventListener(name, (event) => {
          if (!received()) return;
          let parsed: ConversationEvent;
          try {
            parsed = validateConversationEvent(JSON.parse(event.data));
            if (parsed.type !== name) throw new Error("Conversation event type mismatch");
          } catch {
            onConnection("connecting");
            if (onInvalidConversation) onInvalidConversation();
            else onError("Received invalid conversation state.");
            return;
          }
          onConversation(parsed);
          if (parsed.type === "conversation-state" && foundationReady) onConnection("connected");
        });
      }
    }
    if (onDiscovery) {
      current.addEventListener("session-discovery", (event) => {
        if (!received()) return;
        let parsed: SessionDiscovery;
        try {
          parsed = validateSessionDiscovery(JSON.parse(event.data));
        } catch {
          if (onInvalidDiscovery) onInvalidDiscovery();
          else onError("Received invalid session discovery state.");
          return;
        }
        onDiscovery(parsed);
      });
    }
    for (const name of ["change", "pending-change", "error"] as const) {
      current.addEventListener(`notification-${name}`, () => {
        if (!received()) return;
        publishNotificationEvent(name);
      });
    }
    current.addEventListener("question-recovery-change", () => {
      if (received()) publishQuestionRecoveryChange();
    });
    if (id) current.addEventListener("heartbeat", received);
    if (id)
      current.addEventListener("backend-shutdown", (event) => {
        if (!received()) return;
        let value: unknown;
        try {
          value = JSON.parse(event.data);
        } catch {
          onError("Received an invalid backend shutdown notification.");
          return;
        }
        if (
          typeof value !== "object" ||
          value === null ||
          !("type" in value) ||
          value.type !== "backend-shutdown"
        ) {
          onError("Received an invalid backend shutdown notification.");
          return;
        }
        onError("The backend is shutting down. Your saved drafts remain on this device.");
      });
    current.addEventListener("error", (event) => {
      if (source !== current) return;
      foundationReady = false;
      if (event instanceof MessageEvent) {
        onError("The application event stream failed.");
        if (!remote) onConnection("connecting");
      } else if (!remote) {
        onConnection(wasConnected ? "reconnecting" : "connecting");
      }
      if (remote) remote.disconnected();
    });
  }

  if (isRemoteMode()) {
    remote = connectRemoteController(connect, (message) => {
      source?.close();
      source = undefined;
      clearTimeout(streamTimer);
      onConnection(wasConnected ? "reconnecting" : "connecting", message);
      if (message) onError(message);
    });
  } else {
    connect();
  }
  const onPageHide = () => remote?.disconnected();
  if (remote && typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
  return () => {
    if (remote && typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
    source?.close();
    source = undefined;
    clearTimeout(streamTimer);
    remote?.close();
  };
}

export async function saveDebug(debug: boolean, fullPayload = false) {
  return validateDebugActionResult(
    await requestJson(
      "/api/settings/debug",
      "Cannot save settings",
      postJson({ debug, fullPayload }),
    ),
  );
}

export async function saveComposerSendKey(
  sendKey: ComposerSendKey,
  busySend?: ComposerBusySend,
  questionPresentation?: QuestionPresentation,
  editLatestKey?: ComposerEditLatestKey,
  questionContextExpanded?: boolean,
) {
  return validateSettings(
    await requestJson(
      "/api/settings/composer",
      "Cannot save the composer preference",
      postJson({
        sendKey,
        ...(busySend && { busySend }),
        ...(questionPresentation && { questionPresentation }),
        ...(editLatestKey && { editLatestKey }),
        ...(questionContextExpanded !== undefined && { questionContextExpanded }),
      }),
    ),
  );
}

export async function saveNavigation(action: NavigationAction) {
  return validateSettings(
    await requestJson("/api/settings/navigation", "Cannot save pins", postJson(action)),
  );
}
