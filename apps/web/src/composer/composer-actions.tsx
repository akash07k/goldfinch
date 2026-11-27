import type { ComposerBusySend, ComposerSendKey } from "contracts";
import { Button } from "@/components/ui/button";

export function ComposerActions({
  available,
  sending,
  attachmentsBusy,
  hasContent,
  sessionIdle,
  sendKey,
  busySend,
  send,
}: {
  available: boolean;
  sending: boolean;
  attachmentsBusy: boolean;
  hasContent: boolean;
  sessionIdle: boolean | undefined;
  sendKey: ComposerSendKey;
  busySend: ComposerBusySend;
  send: (mode?: "steer" | "followUp") => Promise<void>;
}) {
  const disabled = !available || sending || attachmentsBusy || !hasContent;
  const modeLabel = busySend === "steer" ? "Steer" : "Follow-up";
  return (
    <>
      <Button
        type="button"
        disabled={disabled}
        aria-label={sessionIdle === false ? `Send (${modeLabel})` : undefined}
        aria-keyshortcuts={
          available && !sending && !attachmentsBusy && hasContent
            ? sendKey === "enter"
              ? "Enter"
              : "Control+Enter"
            : undefined
        }
        onClick={() => void send()}
      >
        {sending ? "Sending..." : "Send"}
      </Button>
      {sessionIdle === false && (
        <Button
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
