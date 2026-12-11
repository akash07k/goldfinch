import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { ConversationSelection, ConversationState } from "contracts";
import { loadConversationSelection, loadSessionVisits, openConversation } from "./conversation";
import { toastForeground } from "../feedback/foreground-toast";
import { sessionPathKey } from "../sessions/session-path";
import { captureRequestOwner, isRemoteMode } from "../platform/http";
import { useFrontendDrafts } from "../composer/draft/frontend-drafts";
import { hasDesktop } from "../platform/desktop-detection";

export function useConversationRestore(
  session: ConversationState["session"],
  connected: boolean,
  restored: boolean,
  setRestored: (restored: boolean) => void,
  select: (saved: ConversationSelection | null, replacedFile?: string) => void,
  setUsable: (usable: boolean) => void,
  setError: (message: string) => void,
  setLoading: (loading: boolean) => void,
  prepareReplacement: (
    saved: ConversationSelection | null,
    replacedFile?: string,
  ) => Promise<string | undefined>,
) {
  const { store } = useFrontendDrafts();
  const mounted = useRef(false);
  const currentSession = useRef(session);
  useLayoutEffect(() => {
    currentSession.current = session;
  }, [session]);
  const restore = useCallback(
    (current: ConversationState["session"], active: () => boolean) => {
      const ownerIsCurrent = captureRequestOwner();
      return restoreConversation({
        current,
        active: () => active() && ownerIsCurrent(),
        select,
        setUsable,
        setError,
        setLoading,
        prepareReplacement,
        localSelection: () => store?.loadSelection() ?? null,
        restoreLastVisit: hasDesktop() && !isRemoteMode(),
        latestSession: () => currentSession.current,
      });
    },
    [select, setUsable, setError, setLoading, prepareReplacement, store],
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (restored || (isRemoteMode() && !connected)) return;
    let active = true;
    const ownerIsCurrent = captureRequestOwner();
    void restore(currentSession.current, () => active && ownerIsCurrent()).then(() => {
      if (active && ownerIsCurrent()) setRestored(true);
    });
    return () => {
      active = false;
    };
  }, [connected, restore, restored, setRestored]);
  return { restore, mounted };
}

export async function restoreConversation({
  current,
  active,
  select,
  setUsable,
  setError,
  setLoading,
  prepareReplacement,
  localSelection,
  restoreLastVisit = false,
  latestSession,
}: {
  current: ConversationState["session"];
  active: () => boolean;
  select: (saved: ConversationSelection | null, replacedFile?: string) => void;
  setUsable: (usable: boolean) => void;
  setError: (message: string) => void;
  setLoading: (loading: boolean) => void;
  prepareReplacement: (
    saved: ConversationSelection | null,
    replacedFile?: string,
  ) => Promise<string | undefined>;
  localSelection?: () => ConversationSelection | null;
  restoreLastVisit?: boolean;
  latestSession?: () => ConversationState["session"];
}) {
  try {
    let local = localSelection?.() ?? null;
    let remote = await loadConversationSelection();
    if (!active()) return;
    let saved = local ?? remote;
    if (!saved && !current && restoreLastVisit) {
      const last = (await loadSessionVisits())[0];
      if (!active()) return;
      remote = await loadConversationSelection();
      if (!active()) return;
      local = localSelection?.() ?? null;
      current = latestSession ? latestSession() : current;
      saved = local ?? remote;
      if (last && !saved && !current) saved = { ...last, persistence: "persisted", draft: "" };
    }
    const pending = await prepareReplacement(saved);
    if (!active()) return;
    select(saved, pending);
    const localNeedsOpen =
      local &&
      (!remote ||
        sessionPathKey(remote.sessionFile) !== sessionPathKey(local.sessionFile) ||
        (current?.sessionFile &&
          sessionPathKey(current.sessionFile) !== sessionPathKey(local.sessionFile)));
    if (saved && (!current || localNeedsOpen)) {
      const previousFile = saved.sessionFile;
      const previousPersistence = saved.persistence;
      await openConversation({ cwd: saved.cwd, sessionFile: saved.sessionFile });
      if (!active()) return;
      saved = await loadConversationSelection();
      if (!saved) throw new Error("The opened conversation has no saved selection.");
      if (!active()) return;
      const replaced = sessionPathKey(saved.sessionFile) !== sessionPathKey(previousFile);
      if (replaced) {
        if (previousPersistence !== "unpersisted")
          throw new Error("A different conversation was selected while restoring.");
        await prepareReplacement(saved, previousFile);
        if (!active()) return;
      }
      select(saved, replaced ? previousFile : undefined);
    } else if (current && !saved) {
      throw new Error("The open conversation has no saved selection.");
    }
    if (active()) setUsable(true);
  } catch (failure) {
    if (active()) {
      const message =
        failure instanceof Error ? failure.message : "Cannot restore the conversation.";
      setError(message);
      toastForeground(message, "error");
    }
  } finally {
    if (active()) setLoading(false);
  }
}
