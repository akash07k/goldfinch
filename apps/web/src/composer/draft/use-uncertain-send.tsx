import { useCallback, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../../feedback/foreground-announcement";
import { useBrowserLeaveWarning } from "../../platform/use-browser-leave-warning";

export function useUncertainSend(
  editor: RefObject<HTMLTextAreaElement | null>,
  canReview: boolean,
  clearError: () => void,
  sending: boolean,
) {
  const uncertainSend = useRef(false);
  const [uncertain, setUncertain] = useState<"unknown" | "accepted" | null>(null);
  useBrowserLeaveWarning(Boolean(uncertain) || sending);
  const setUncertainSend = useCallback((value: boolean, accepted = false) => {
    uncertainSend.current = value;
    setUncertain(value ? (accepted ? "accepted" : "unknown") : null);
  }, []);
  const recovery = uncertain ? (
    <div>
      <p>
        {uncertain === "accepted"
          ? "The backend accepted the previous send. Review the conversation before deciding what to do with this draft."
          : "A previous send could not be confirmed. Review the conversation before acknowledging it; reviewing does not establish whether the message was sent."}
      </p>
      <Button
        type="button"
        disabled={!canReview}
        onClick={() => {
          setUncertainSend(false);
          clearError();
          if (document.hasFocus()) editor.current?.focus();
          announceForeground("Send uncertainty acknowledged.");
        }}
      >
        I reviewed the conversation
      </Button>
    </div>
  ) : null;
  return { uncertainSend, setUncertainSend, recovery };
}
