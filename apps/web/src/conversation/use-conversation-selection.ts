import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ConversationSelection } from "contracts";
import { loadConversationSelection, openConversation } from "./conversation";
import { toastForeground } from "../feedback/foreground-toast";
import { captureRequestOwner, isRemoteMode } from "../platform/http";
import { sessionPathKey } from "../sessions/session-path";
import { useFrontendDrafts } from "../composer/draft/frontend-drafts";

export function replacedUnsentFile(
  target: string | undefined,
  saved: ConversationSelection,
  drafts: (ConversationSelection | null)[],
) {
  if (!target || sessionPathKey(target) === sessionPathKey(saved.sessionFile)) return undefined;
  const source = drafts.find(
    (draft) => draft && sessionPathKey(draft.sessionFile) === sessionPathKey(target),
  );
  return source?.persistence === "unpersisted" ? target : undefined;
}

export function useConversationSelection(
  connected: boolean,
  setUsable: (usable: boolean) => void,
  setLoading: (loading: boolean) => void,
  setError: (message: string) => void,
  enabled = true,
  flushDraft?: () => Promise<void>,
  flushTargetDraft?: (sessionFile: string) => Promise<void>,
  settleDraft?: (sessionFile: string) => Promise<void>,
) {
  const { store, error: storageError } = useFrontendDrafts();
  const [selection, setSelection] = useState<ConversationSelection | null>();
  const [drafts, setDrafts] = useState<ConversationSelection[]>([]);
  const wasConnected = useRef(connected);
  const reconnecting = useRef(false);
  const pendingReplacement = useRef<{ from: string; to: string }>(undefined);
  const currentSelection = useRef(selection);
  useLayoutEffect(() => {
    currentSelection.current = selection;
  }, [selection]);

  const select = useCallback(
    (saved: ConversationSelection | null, replacedFile?: string) => {
      if (saved && replacedFile) {
        if (!store) throw new Error(storageError ?? "Local draft storage is unavailable.");
        const previous = store.load(replacedFile);
        if (previous?.draft) {
          if (store.load(saved.sessionFile)?.draft)
            throw new Error("This frontend already has a draft for the reopened conversation.");
          store.save({ ...saved, draft: previous.draft });
        }
        const pending = pendingReplacement.current;
        if (
          pending &&
          sessionPathKey(pending.from) === sessionPathKey(replacedFile) &&
          sessionPathKey(pending.to) === sessionPathKey(saved.sessionFile)
        )
          pendingReplacement.current = undefined;
      }
      store?.saveSelection(saved);
      setSelection(saved);
      if (!saved) return;
      setDrafts((current) => {
        const savedPath = sessionPathKey(saved.sessionFile);
        return current.some((entry) => sessionPathKey(entry.sessionFile) === savedPath)
          ? current.map((entry) =>
              sessionPathKey(entry.sessionFile) === savedPath ? saved : entry,
            )
          : [...current, saved];
      });
    },
    [storageError, store],
  );

  const prepareReplacement = useCallback(
    async (saved: ConversationSelection | null, replacedFile?: string, requireDraft = false) => {
      if (!saved) return undefined;
      if (replacedFile) pendingReplacement.current = { from: replacedFile, to: saved.sessionFile };
      const pending = pendingReplacement.current;
      if (!pending || sessionPathKey(pending.to) !== sessionPathKey(saved.sessionFile))
        return undefined;
      await flushDraft?.();
      await flushTargetDraft?.(pending.from);
      await settleDraft?.(pending.from);
      if (requireDraft && !store?.load(pending.from)?.draft)
        throw new Error("The local recovery draft is no longer available.");
      return pending.from;
    },
    [flushDraft, flushTargetDraft, settleDraft, store],
  );

  const forgetDraft = useCallback((sessionFile: string) => {
    const key = sessionPathKey(sessionFile);
    setDrafts((current) => current.filter((entry) => sessionPathKey(entry.sessionFile) !== key));
  }, []);

  const discardOwnDraft = useCallback(
    (sessionFile: string) => {
      try {
        const saved = store?.load(sessionFile);
        if (saved) store?.save({ ...saved, draft: "" });
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        toastForeground(
          `Session closed, but its local draft could not be discarded: ${message}`,
          "error",
        );
      }
    },
    [store],
  );

  const clearUnavailableSelection = useCallback(() => {
    try {
      select(null);
      setError("");
      setUsable(true);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setError(message);
      toastForeground(message, "error");
    }
  }, [select, setError, setUsable]);

  useLayoutEffect(() => {
    if (!isRemoteMode()) return;
    if (!enabled) {
      wasConnected.current = connected;
      reconnecting.current = false;
      return;
    }
    if (!connected) {
      if (wasConnected.current) reconnecting.current = true;
      return;
    }
    if (!wasConnected.current && currentSelection.current) reconnecting.current = true;
    wasConnected.current = true;
    if (!reconnecting.current) return;
    reconnecting.current = false;
    const ownerIsCurrent = captureRequestOwner();
    let active = true;
    setUsable(false);
    setLoading(true);
    void loadConversationSelection()
      .then(async (saved) => {
        if (!active || !ownerIsCurrent()) return;
        const previous = currentSelection.current;
        let replacedFile: string | undefined;
        if (
          previous &&
          (!saved || sessionPathKey(saved.sessionFile) !== sessionPathKey(previous.sessionFile))
        ) {
          await openConversation({ cwd: previous.cwd, sessionFile: previous.sessionFile });
          if (!active || !ownerIsCurrent()) return;
          saved = await loadConversationSelection();
          if (!saved) throw new Error("The reopened conversation has no saved selection.");
          if (
            previous.persistence !== "unpersisted" &&
            sessionPathKey(saved.sessionFile) !== sessionPathKey(previous.sessionFile)
          )
            throw new Error("A different conversation was selected while reconnecting.");
          if (sessionPathKey(saved.sessionFile) !== sessionPathKey(previous.sessionFile))
            replacedFile = previous.sessionFile;
        }
        if (!active || !ownerIsCurrent()) return;
        replacedFile = await prepareReplacement(saved, replacedFile);
        if (!active || !ownerIsCurrent()) return;
        select(saved, replacedFile);
        setError("");
        setUsable(true);
      })
      .catch((failure: unknown) => {
        if (!active || !ownerIsCurrent()) return;
        const message =
          failure instanceof Error ? failure.message : "Cannot reload the conversation.";
        setError(message);
        toastForeground(message, "error");
      })
      .finally(() => {
        if (active && ownerIsCurrent()) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [connected, enabled, prepareReplacement, select, setError, setLoading, setUsable]);

  return {
    selection,
    setSelection,
    drafts,
    select,
    forgetDraft,
    discardOwnDraft,
    prepareReplacement,
    clearUnavailableSelection,
  };
}
