import { Button } from "@/components/ui/button";
import type { ConversationSelection } from "contracts";
import { focusConversationWhenRemoved } from "../composer/focus-when-removed";
import { LlamaRecoveryDialog } from "../settings/providers/llama-recovery-dialog";
import { sessionPathKey } from "../sessions/session-path";

export function ConversationStartupRecovery({
  connected,
  loading,
  error,
  failed,
  working,
  canRetry,
  onRestore,
  onStartNew,
  onRetry,
  onProviderSetup,
}: {
  connected: boolean;
  loading: boolean;
  error: string;
  failed: boolean;
  working: boolean;
  canRetry: boolean;
  onRestore: () => void;
  onStartNew: () => void;
  onRetry: () => void;
  onProviderSetup?: () => void;
}) {
  return (
    <>
      {error && (
        <div>
          <p>{error}</p>
          {!working && (
            <>
              <Button
                ref={focusConversationWhenRemoved}
                id={connected && !loading ? "session-connection-recovery" : undefined}
                type="button"
                disabled={!connected || loading}
                onClick={onRestore}
              >
                Retry
              </Button>
              <p>Saved local drafts remain available under Review saved local drafts.</p>
              <Button
                ref={focusConversationWhenRemoved}
                type="button"
                disabled={!connected || loading}
                onClick={onStartNew}
              >
                Start a different conversation
              </Button>
            </>
          )}
        </div>
      )}
      {failed && (
        <section aria-label="Conversation startup recovery">
          <p>
            Conversation startup failed. If no model is available, configure a provider, then retry.
            Your draft will not be sent automatically.
          </p>
          <Button type="button" disabled={!canRetry || !onProviderSetup} onClick={onProviderSetup}>
            Open provider setup
          </Button>
          <LlamaRecoveryDialog disabled={!connected || loading} />
          <Button type="button" disabled={!canRetry} onClick={onRetry}>
            Retry opening conversation
          </Button>
        </section>
      )}
    </>
  );
}

export function UnsentDraftError({
  connected,
  error,
  onRetry,
}: {
  connected: boolean;
  error: string;
  onRetry: () => void;
}) {
  return (
    <>
      <p>Cannot check unsent drafts: {error}</p>
      <Button
        ref={focusConversationWhenRemoved}
        type="button"
        disabled={!connected}
        onClick={onRetry}
      >
        Retry checking drafts
      </Button>
    </>
  );
}

export function UnsentDraft({
  draft,
  selection,
  disabled,
  onOpen,
  onCopy,
}: {
  draft: ConversationSelection | null;
  selection: ConversationSelection | null | undefined;
  disabled: boolean;
  onOpen: () => void;
  onCopy: () => void;
}) {
  if (
    !draft ||
    (selection && sessionPathKey(draft.sessionFile) === sessionPathKey(selection.sessionFile))
  )
    return null;
  return (
    <div>
      <p>Unsent draft in {draft.cwd}. Only text is restored; add attachments again.</p>
      <Button type="button" disabled={disabled} onClick={onOpen}>
        Open unsent draft
      </Button>
      <p>Alternatively, copy the text to a new conversation without its previous history.</p>
      <Button type="button" disabled={disabled} onClick={onCopy}>
        Copy draft to a new conversation
      </Button>
    </div>
  );
}
