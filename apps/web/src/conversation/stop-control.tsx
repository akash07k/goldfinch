import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConversationState } from "contracts";
import { Button } from "@/components/ui/button";
import { stopConversation } from "./conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";

export function StopControl({
  session,
  connected,
  onStoppingChange,
}: {
  session: ConversationState["session"];
  connected: boolean;
  onStoppingChange?: (stopping: boolean) => void;
}) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const requested = useRef(false);
  const stopButton = useRef<HTMLButtonElement | null>(null);
  // A stop failure no longer applies once the work ends or another session is shown.
  const work = `${session?.sessionId} ${session?.idle}`;
  const latestWork = useRef(work);
  useLayoutEffect(() => {
    latestWork.current = work;
  }, [work]);
  const available =
    connected &&
    !!session &&
    !session.idle &&
    session.status !== "failed" &&
    session.status !== "closed";
  const setStopButton = useCallback((element: HTMLButtonElement | null) => {
    if (!element && stopButton.current === document.activeElement) {
      document.getElementById("conversation-draft")?.focus();
    }
    stopButton.current = element;
  }, []);
  const stop = useCallback(async () => {
    if (requested.current) {
      announceForeground("Already stopping.");
      return;
    }
    if (!connected) {
      announceForeground("Cannot stop while disconnected.");
      return;
    }
    if (!session || session.status === "failed" || session.status === "closed") {
      announceForeground("Conversation state is unavailable.");
      return;
    }
    if (!available) {
      announceForeground("Nothing to stop.");
      return;
    }
    requested.current = true;
    if (stopButton.current === document.activeElement) {
      document.getElementById("conversation-draft")?.focus();
    }
    setStopping(true);
    onStoppingChange?.(true);
    setError("");
    try {
      await stopConversation(session.sessionId);
    } catch (failure) {
      if (latestWork.current !== work) return;
      const detail = failure instanceof Error ? failure.message : "";
      const message =
        !detail || detail === "Cannot stop the conversation"
          ? "Cannot stop the conversation. Try again."
          : `Cannot stop: ${detail}`;
      setError(message);
      toastForeground(message, "error");
    } finally {
      requested.current = false;
      setStopping(false);
      onStoppingChange?.(false);
    }
  }, [available, connected, onStoppingChange, session, work]);
  const [shownWork, setShownWork] = useState(work);
  if (shownWork !== work) {
    setShownWork(work);
    setError("");
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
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
  }, [stop]);
  return (
    <>
      {(available ||
        stopping ||
        (!!session &&
          !session.idle &&
          session.status !== "failed" &&
          session.status !== "closed")) && (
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
      {error && <p>{error}</p>}
    </>
  );
}
