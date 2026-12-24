import { useEffect, useState } from "react";
import type { ConversationSelection } from "contracts";
import { useFrontendDrafts } from "../composer/draft/frontend-drafts";
import { toastForeground } from "../feedback/foreground-toast";
import { sessionPathKey } from "../sessions/session-path";

export function useUnsentDraft(
  usable: boolean,
  sessionFile: string | undefined,
  sessionId: string | undefined,
) {
  const { store, error: storageError } = useFrontendDrafts();
  const [unsent, setUnsent] = useState<ConversationSelection | null>(null);
  const [unsentError, setUnsentError] = useState("");
  const [unsentRetry, setUnsentRetry] = useState(0);

  useEffect(() => {
    if (!usable) return;
    try {
      if (!store) throw new Error(storageError ?? "Local draft storage is unavailable.");
      const current = sessionFile && sessionPathKey(sessionFile);
      // oxlint-disable-next-line react/set-state-in-effect -- Synchronize with persistent draft storage.
      setUnsent(
        store.listOwn().find((draft) => sessionPathKey(draft.sessionFile) !== current) ?? null,
      );
      setUnsentError("");
    } catch (failure) {
      setUnsent(null);
      const message = failure instanceof Error ? failure.message : "Unknown error.";
      setUnsentError(message);
      toastForeground(`Cannot check unsent drafts: ${message}`, "error");
    }
  }, [usable, sessionFile, sessionId, unsentRetry, store, storageError]);

  return {
    unsent,
    setUnsent,
    unsentError,
    retryUnsent: () => setUnsentRetry((value) => value + 1),
  };
}
