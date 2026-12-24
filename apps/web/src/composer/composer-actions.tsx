import type { ComposerBusySend, ComposerSendKey, ConversationState } from "contracts";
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
  busySend,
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
  busySend: ComposerBusySend;
  send: (mode?: "steer" | "followUp") => Promise<void>;
}) {
  const disabled = !available || sending || stopping || attachmentsBusy || !hasContent;
  const sendShortcut =
    available && !sending && !attachmentsBusy && !stopping
      ? sendKey === "enter"
        ? "Enter"
        : "Control+Enter"
      : undefined;
  const busyShortcut = session?.idle === false ? sendShortcut : undefined;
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
            aria-keyshortcuts={sendShortcut}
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
          aria-keyshortcuts={busySend === "steer" ? busyShortcut : undefined}
          onClick={() => void send("steer")}
        >
          Steer
        </Button>
      )}
      <Button
        type="button"
        variant="secondary"
        disabled={disabled}
        aria-keyshortcuts={
          busySend === "followUp" && busyShortcut ? `Control+Q ${busyShortcut}` : "Control+Q"
        }
        onClick={() => void send("followUp")}
      >
        Follow-up
      </Button>
    </>
  );
}
