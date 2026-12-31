import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ConversationSelection, OpenConversation, SessionDiscovery } from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { isQuitDraftPaused } from "../platform/quit-draft";
import { isDeletionDraftPaused } from "../sessions/recovery/deletion-draft";
import { sessionPathKey } from "../sessions/session-path";

export type ConversationTab = { cwd: string; sessionFile: string };

export function conversationTabLabel(tab: ConversationTab, discovery?: SessionDiscovery) {
  const key = sessionPathKey(tab.sessionFile);
  const match =
    discovery?.type === "session-discovery"
      ? discovery.directories
          .flatMap((directory) => directory.sessions)
          .find((entry) => sessionPathKey(entry.path) === key)
      : undefined;
  return match?.name || match?.firstMessage || tab.sessionFile.split(/[\\/]/).pop() || "Session";
}

export function useConversationTabs({
  selection,
  restored,
  connected,
  canSwitch,
  mounted,
  closedLastTabRef,
  select,
  switchSession,
  flushDraft,
  settleDraft,
  isSwitchPaused,
  setSwitchPaused,
  setSwitching,
  onEmptyChange,
}: {
  selection: ConversationSelection | null | undefined;
  restored: boolean;
  connected: boolean;
  canSwitch: boolean;
  mounted: RefObject<boolean>;
  closedLastTabRef: RefObject<boolean>;
  select: (selection: ConversationSelection | null) => void;
  switchSession: (target: ConversationTab) => Promise<boolean>;
  flushDraft: () => Promise<void>;
  settleDraft: (sessionFile: string) => Promise<void>;
  isSwitchPaused: () => boolean;
  setSwitchPaused: (paused: boolean) => void;
  setSwitching: (switching: boolean) => void;
  onEmptyChange?: (empty: boolean) => void;
}) {
  const [tabs, setTabs] = useState<ConversationTab[]>([]);
  const previous = useRef<string>(undefined);
  const pendingFocus = useRef<string>(undefined);
  const currentSelection = useRef(selection);
  const currentlyConnected = useRef(connected);
  useLayoutEffect(() => {
    onEmptyChange?.(closedLastTabRef.current && selection === null);
  }, [selection, closedLastTabRef, onEmptyChange]);
  useLayoutEffect(() => {
    currentSelection.current = selection;
    currentlyConnected.current = connected;
  }, [selection, connected]);
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const target = pendingFocus.current;
    pendingFocus.current = undefined;
    [...document.querySelectorAll<HTMLElement>('[role="tab"][data-session-tab]')]
      .find((element) => element.dataset.sessionTab === target)
      ?.focus();
  }, [tabs]);
  useLayoutEffect(() => {
    if (!restored || !selection || closedLastTabRef.current) return;
    const old = previous.current;
    previous.current = selection.sessionFile;
    setTabs((current) => {
      if (
        current.some(
          (entry) => sessionPathKey(entry.sessionFile) === sessionPathKey(selection.sessionFile),
        )
      )
        return current;
      const tab = { cwd: selection.cwd, sessionFile: selection.sessionFile };
      const index = old
        ? current.findIndex((entry) => sessionPathKey(entry.sessionFile) === sessionPathKey(old))
        : -1;
      return index < 0 ? [...current, tab] : current.map((entry, i) => (i === index ? tab : entry));
    });
  }, [restored, selection, closedLastTabRef]);

  function switched(saved: ConversationSelection, target: OpenConversation, openInNewTab: boolean) {
    closedLastTabRef.current = false;
    setTabs((current) => {
      const key = sessionPathKey(saved.sessionFile);
      if (current.some((tab) => sessionPathKey(tab.sessionFile) === key)) return current;
      const tab = { cwd: saved.cwd, sessionFile: saved.sessionFile };
      if (openInNewTab || !("sessionFile" in target) || !target.sessionFile || !selection)
        return [...current, tab];
      const old = sessionPathKey(selection.sessionFile);
      const index = current.findIndex((entry) => sessionPathKey(entry.sessionFile) === old);
      if (index < 0) return [...current, tab];
      return current.map((entry, entryIndex) => (entryIndex === index ? tab : entry));
    });
  }

  function removeDeleted(sessionFile: string) {
    const key = sessionPathKey(sessionFile);
    setTabs((current) => current.filter((entry) => sessionPathKey(entry.sessionFile) !== key));
  }

  async function close(tab: ConversationTab, label: string) {
    const key = sessionPathKey(tab.sessionFile);
    const index = tabs.findIndex((entry) => sessionPathKey(entry.sessionFile) === key);
    if (index < 0) return;
    const active = selection && sessionPathKey(selection.sessionFile) === key;
    if (!active) {
      if (
        document.activeElement instanceof HTMLElement &&
        document.activeElement.dataset.sessionTab === tab.sessionFile
      )
        pendingFocus.current = (tabs[index + 1] ?? tabs[index - 1])?.sessionFile;
      removeDeleted(tab.sessionFile);
      announceForeground(`Closed ${label} tab.`);
      return;
    }
    if (
      !canSwitch ||
      isQuitDraftPaused() ||
      isSwitchPaused() ||
      isDeletionDraftPaused(tab.sessionFile)
    ) {
      announceForeground("Session switching is unavailable.");
      return;
    }
    const adjacent = tabs[index + 1] ?? tabs[index - 1];
    if (adjacent) {
      if (await switchSession(adjacent)) {
        pendingFocus.current = adjacent.sessionFile;
        removeDeleted(tab.sessionFile);
        announceForeground(`Closed ${label} tab.`);
      }
      return;
    }
    setSwitchPaused(true);
    setSwitching(true);
    try {
      await flushDraft();
      await settleDraft(tab.sessionFile);
      if (!mounted.current) return;
      if (
        !currentlyConnected.current ||
        !currentSelection.current ||
        sessionPathKey(currentSelection.current.sessionFile) !== key ||
        isQuitDraftPaused() ||
        isDeletionDraftPaused(tab.sessionFile)
      )
        throw new Error("Session closing is unavailable.");
      select(null);
      closedLastTabRef.current = true;
      setTabs([]);
      document.getElementById("sessions-disclosure")?.focus();
      announceForeground(`Closed ${label} tab.`);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      toastForeground(`Cannot close the tab: ${message}`, "error");
    } finally {
      setSwitchPaused(false);
      if (mounted.current) setSwitching(false);
    }
  }

  async function activate(tab: ConversationTab) {
    if (!canSwitch) {
      announceForeground("Session switching is unavailable.");
      return;
    }
    if (!(await switchSession(tab)))
      document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }

  return { tabs, switched, removeDeleted, close, activate };
}
