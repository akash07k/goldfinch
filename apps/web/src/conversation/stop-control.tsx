import { useCallback, useEffect, useRef, useState } from "react";
import type { ConversationState } from "contracts";
import { Button } from "@/components/ui/button";
import { stopConversation } from "./conversation";
import { toastForeground } from "../feedback/foreground-toast";

export function StopControl({
  session,
  connected,
}: {
  session: NonNullable<ConversationState["session"]>;
  connected: boolean;
}) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const requested = useRef(false);
  const stopButton = useRef<HTMLButtonElement | null>(null);
  const available =
    connected && !session.idle && session.status !== "failed" && session.status !== "closed";
  const setStopButton = useCallback((element: HTMLButtonElement | null) => {
    if (!element && stopButton.current === document.activeElement) {
      document.getElementById("conversation-draft")?.focus();
    }
    stopButton.current = element;
  }, []);
  const stop = useCallback(async () => {
    if (!available || requested.current) return;
    requested.current = true;
    if (stopButton.current === document.activeElement) {
      document.getElementById("conversation-draft")?.focus();
    }
    setStopping(true);
    setError("");
    try {
      await stopConversation(session.sessionId);
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : "Cannot stop the conversation.";
      setError(detail);
      toastForeground(`Cannot stop: ${detail}`, "error");
    } finally {
      requested.current = false;
      setStopping(false);
    }
  }, [available, session.sessionId]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        !available ||
        event.key !== "Escape" ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      void stop();
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [available, stop]);
  return (
    <>
      {(available || stopping) && (
        <Button
          ref={setStopButton}
          type="button"
          disabled={!available || stopping}
          aria-keyshortcuts="Shift+Escape"
          onClick={() => void stop()}
        >
          {stopping ? "Stopping..." : "Stop"}
        </Button>
      )}
      {error && <p>Cannot stop: {error}</p>}
    </>
  );
}
