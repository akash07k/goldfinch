import { useLayoutEffect, useRef, type RefObject } from "react";
import type {
  ConversationSelection,
  ConversationState,
  OpenConversation,
  SessionDiscovery,
} from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { isQuitDraftPaused } from "../platform/quit-draft";
import { isDeletionDraftPaused } from "../sessions/recovery/deletion-draft";
import { openedSessionMessage } from "../sessions/session-shortcuts";
import { sessionPathKey } from "../sessions/session-path";
import { loadConversationSelection, openConversation } from "./conversation";
import { switchBlocked, type useSwitchDraft } from "./use-switch-draft";

type SwitchOptions = {
  target: OpenConversation;
  announce: boolean;
  openHistory: boolean;
  ownerReports: boolean;
  copyDraftFrom?: string;
  openInNewTab: boolean;
};

type SwitchContext = {
  discovery?: SessionDiscovery;
  mounted: RefObject<boolean>;
  switchGeneration: RefObject<number>;
  focusAfterSwitch: RefObject<boolean>;
  switchAnnouncement: RefObject<string | undefined>;
  historyRequestId: RefObject<number>;
  switchDraft: ReturnType<typeof useSwitchDraft>;
  setHistoryRequest: (request: { sessionId: string; key: number } | undefined) => void;
  setSwitching: (switching: boolean) => void;
  setError: (message: string) => void;
  setUsable: (usable: boolean) => void;
  prepareReplacement: (
    saved: ConversationSelection | null,
    replacedFile?: string,
    requireDraft?: boolean,
  ) => Promise<string | undefined>;
  select: (saved: ConversationSelection | null, replacedFile?: string) => void;
  setUnsent: (value: null) => void;
  keepEmpty: () => boolean;
  invalidate: () => void;
  switched: (saved: ConversationSelection, target: OpenConversation, openInNewTab: boolean) => void;
};

export function useConversationFocus(
  sessionFile: string | undefined,
  switching: boolean,
  {
    usable,
    connected,
    session,
    focusStartupComposer,
  }: {
    usable: boolean;
    connected: boolean;
    session: ConversationState["session"];
    focusStartupComposer?: (hasQuestion: boolean) => void;
  },
) {
  const focusAfterSwitch = useRef(false);
  const switchAnnouncement = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (!switching && focusAfterSwitch.current) {
      focusAfterSwitch.current = false;
      if (!document.querySelector('[data-slot="dialog-content"][data-open]'))
        document.getElementById("conversation-draft")?.focus();
      if (switchAnnouncement.current) {
        announceForeground(switchAnnouncement.current);
        switchAnnouncement.current = undefined;
      }
    }
  }, [sessionFile, switching]);
  useLayoutEffect(() => {
    if (usable && connected && !switching && session?.status === "ready")
      focusStartupComposer?.(session.inputs.length > 0);
  }, [
    usable,
    connected,
    switching,
    sessionFile,
    session?.sessionFile,
    session?.status,
    session?.inputs.length,
    focusStartupComposer,
  ]);
  return { focusAfterSwitch, switchAnnouncement };
}

export async function switchConversation(
  { target, announce, openHistory, ownerReports, copyDraftFrom, openInNewTab }: SwitchOptions,
  context: SwitchContext,
) {
  const {
    discovery,
    mounted,
    switchGeneration,
    focusAfterSwitch,
    switchAnnouncement,
    historyRequestId,
    setHistoryRequest,
    setSwitching,
    setError,
    setUsable,
    prepareReplacement,
    select,
    setUnsent,
    keepEmpty,
    invalidate,
    switched,
  } = context;
  const { flushDraft, flushTargetDraft, isSwitchPaused, setSwitchPaused } = context.switchDraft;
  const targetFile = "sessionFile" in target ? target.sessionFile : undefined;
  if (targetFile && isDeletionDraftPaused(targetFile)) {
    if (!ownerReports) announceForeground("This session is being prepared for deletion.");
    return false;
  }
  if (isQuitDraftPaused()) {
    if (!ownerReports) announceForeground("Quit requested. Session switching is unavailable.");
    return false;
  }
  if (isSwitchPaused()) {
    if (!ownerReports) announceForeground("Wait for the session switch to finish.");
    return false;
  }
  switchGeneration.current++;
  invalidate();
  setSwitchPaused(true);
  setHistoryRequest(undefined);
  setSwitching(true);
  setError("");
  let attempted = false;
  let flushing = true;
  try {
    await flushDraft();
    await flushTargetDraft(targetFile);
    flushing = false;
    if (!mounted.current) return false;
    if (targetFile && isDeletionDraftPaused(targetFile))
      throw new Error("This session is being prepared for deletion.");
    if (isQuitDraftPaused()) throw new Error("Quit was requested before the session switched.");
    setUsable(false);
    attempted = true;
    const opened = await openConversation(target);
    const saved = await loadConversationSelection();
    if (!saved) throw new Error("The opened conversation has no saved selection.");
    if (!mounted.current) return false;
    focusAfterSwitch.current = true;
    if (announce && targetFile && sessionPathKey(targetFile) === sessionPathKey(saved.sessionFile))
      switchAnnouncement.current = openedSessionMessage(discovery, saved.sessionFile);
    const preparedFile = await prepareReplacement(saved, copyDraftFrom, Boolean(copyDraftFrom));
    if (!mounted.current) return false;
    select(saved, preparedFile);
    switched(saved, target, openInNewTab);
    setUnsent(null);
    setUsable(true);
    if (openHistory) {
      if (!targetFile || sessionPathKey(targetFile) !== sessionPathKey(saved.sessionFile))
        throw new Error("The requested session was not selected; history was not opened.");
      setHistoryRequest({ sessionId: opened.sessionId, key: ++historyRequestId.current });
    }
    return true;
  } catch (failure) {
    if (!mounted.current) return false;
    let message = failure instanceof Error ? failure.message : "Cannot switch the conversation.";
    if (attempted && keepEmpty()) {
      setUsable(true);
    } else if (attempted) {
      try {
        const saved = await loadConversationSelection();
        if (!saved) throw new Error("The selected conversation is unavailable.");
        if (!mounted.current) return false;
        select(saved);
        setUsable(true);
      } catch (reloadFailure) {
        const detail =
          reloadFailure instanceof Error ? reloadFailure.message : String(reloadFailure);
        message = `${message} Cannot reload the selection: ${detail}`;
      }
    }
    setError(message);
    if (!ownerReports) toastForeground(flushing ? switchBlocked : message, "error");
    return false;
  } finally {
    setSwitchPaused(false);
    if (mounted.current) setSwitching(false);
  }
}
