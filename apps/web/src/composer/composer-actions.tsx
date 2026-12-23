import type { ComposerSendKey, ConversationState } from "contracts";
import { Button } from "@/components/ui/button";
import { StopControl } from "../conversation/stop-control";
import { focusMessageBoxWhenRemoved } from "./focus-when-removed";

export function ComposerActions({
  available,
  sending,
  attachmentsBusy,
  hasContent,
  session,
  connected,
  stopping,
  onStoppingChange,
  sendKey,
  send,
}: {
  available: boolean;
  sending: boolean;
  attachmentsBusy: boolean;
  hasContent: boolean;
  session: ConversationState["session"];
  connected: boolean;
  stopping: boolean;
  onStoppingChange: (stopping: boolean) => void;
  sendKey: ComposerSendKey;
  send: (mode?: "steer" | "followUp") => Promise<void>;
}) {
  const disabled = !available || sending || stopping || attachmentsBusy || !hasContent;
  return (
    <>
      <StopControl session={session} connected={connected} onStoppingChange={onStoppingChange} />
      {!stopping &&
        (!session ||
          session.idle ||
          session.status === "failed" ||
          session.status === "closed") && (
          <Button
            ref={focusMessageBoxWhenRemoved}
            type="button"
            disabled={!available || sending || attachmentsBusy}
            aria-keyshortcuts={
              available && !sending && !attachmentsBusy
                ? sendKey === "enter"
                  ? "Enter"
                  : "Control+Enter"
                : undefined
            }
            onClick={() => void send()}
          >
            {sending ? "Sending..." : "Send"}
          </Button>
        )}
      {session?.idle === false && (
        <Button
          ref={focusMessageBoxWhenRemoved}
          type="button"
          variant="secondary"
          disabled={disabled}
          onClick={() => void send("steer")}
        >
          Steer
        </Button>
      )}
      <Button
        type="button"
        variant="secondary"
        disabled={disabled}
        aria-keyshortcuts="Control+Q"
        onClick={() => void send("followUp")}
      >
        Follow-up
      </Button>
    </>
  );
}
