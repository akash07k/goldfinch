import {
  Fragment,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import type {
  ComposerSendKey,
  ComposerBusySend,
  ComposerEditLatestKey,
  ConversationState,
  FeedbackSettings,
  OpenConversation,
  NavigationAction,
  NavigationPreferences,
  ReadingSettings,
  QuestionPresentation,
  SessionDiscovery,
} from "contracts";
import { Button } from "@/components/ui/button";
import { ConversationTabs } from "./conversation-tabs";
import { useConversationTabs } from "./use-conversation-tabs";
import { loadConversationSelection, openConversation } from "./conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { SessionInformation } from "../sessions/presentation/session-information";
import type { SessionInformationControl } from "../sessions/presentation/session-information";
import { SessionTrustDialog, type SessionTrustControl } from "../sessions/session-trust-dialog";
import { SessionModelScope } from "../sessions/models/session-model-scope";
import type { SessionModelScopeControl } from "../sessions/models/session-model-scope";
import { SessionExport } from "../sessions/actions/transfer/session-export";
import type { SessionExportControl } from "../sessions/actions/transfer/session-export";
import { SessionImport } from "../sessions/actions/transfer/session-import";
import type { SessionImportControl } from "../sessions/actions/transfer/session-import";
import { SessionBranch, type SessionBranchControl } from "@/sessions/actions/branch/session-branch";
import {
  SessionHandoff,
  type SessionHandoffControl,
} from "../sessions/actions/handoff/session-handoff";
import { useQuickSessionCommand } from "../sessions/actions/session-quick-commands";
import { isQuitDraftPaused } from "../platform/quit-draft";
import { hasDesktop } from "../platform/desktop-detection";
import { ConversationDraft } from "../composer/conversation-draft";
import { focusConversationWhenRemoved } from "../composer/focus-when-removed";
import {
  ConversationStartupRecovery,
  UnsentDraft,
  UnsentDraftError,
} from "./conversation-startup-recovery";
import { useConversationRestore } from "./conversation-restore";
import { useConversationSelection } from "./use-conversation-selection";
import { switchBlocked, useSwitchDraft } from "./use-switch-draft";
import { useUnsentDraft } from "./use-unsent-draft";
import { isDeletionDraftPaused } from "../sessions/recovery/deletion-draft";
import { useNewSession } from "../sessions/navigation/new-session";
import { SessionTree } from "../sessions/navigation/tree/session-tree";
import type { SessionControlHandler } from "../platform/desktop-commands";
import { openedSessionMessage, useSessionShortcuts } from "@/sessions/session-shortcuts";
import { sessionPathKey } from "../sessions/session-path";
import { navigationCommand, type SessionTreeControl } from "./conversation-navigation-command";
import { StopControl } from "./stop-control";
import { QueuedMessages } from "./queued-messages";
import { SessionTranscript } from "../transcript/session-transcript";
import { InputRequests } from "../inputs/input-requests";
import { QuestionRecovery } from "../questions/question-recovery";
import { useSessionVisits } from "../sessions/navigation/use-session-visits";
import type { TranscriptMessage } from "../transcript/data/transcript-messages";

type Session = ConversationState["session"];
export type ConversationNavigationControl = {
  newSession: () => boolean;
  newChat: () => boolean;
  search: () => boolean;
};
export function ConversationView({
  session,
  connected,
  connecting = false,
  messages = [],
  sendKey = "enter",
  busySend = "steer",
  editLatestKey,
  discovery,
  background,
  navigation,
  onNavigation,
  onSessionControl,
  onProviderSetup,
  focusStartupComposer,
  reading,
  feedback,
  questionPresentation = "modal",
  questionContextExpanded = true,
  onQuestionDialogChange,
  navigationControlRef,
  showSessionPaths,
  onShowSessionPathsChange,
  onEmptyChange,
}: {
  session: Session;
  connected: boolean;
  connecting?: boolean;
  messages?: TranscriptMessage[];
  sendKey?: ComposerSendKey;
  busySend?: ComposerBusySend;
  editLatestKey?: ComposerEditLatestKey;
  discovery?: SessionDiscovery;
  background?: ConversationState["background"];
  navigation?: NavigationPreferences;
  onNavigation?: (action: NavigationAction) => Promise<NavigationPreferences>;
  focusStartupComposer?: (pendingInput: boolean) => void;
  reading?: ReadingSettings;
  feedback?: FeedbackSettings;
  questionPresentation?: QuestionPresentation;
  questionContextExpanded?: boolean;
  onQuestionDialogChange?: (question: { sessionId: string; id: string } | null) => void;
  onSessionControl?: SessionControlHandler;
  onProviderSetup?: () => void;
  navigationControlRef?: Ref<ConversationNavigationControl>;
  showSessionPaths?: boolean;
  onShowSessionPathsChange?: (show: boolean) => void;
  onEmptyChange?: (empty: boolean) => void;
}) {
  const [usable, setUsable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);
  const closedLastTab = useRef(false);
  const keepEmptyOnReconnect = useCallback(() => closedLastTab.current, []);
  const quickSessionCommand = useQuickSessionCommand();
  const {
    flushDraft,
    flushTargetDraft,
    isDraftMounted,
    isSwitchPaused,
    registerSwitchDraft,
    setSwitchPaused,
    settleDraft,
  } = useSwitchDraft();
  const selectionState = useConversationSelection(
    connected,
    setUsable,
    setLoading,
    setError,
    restored,
    flushDraft,
    flushTargetDraft,
    settleDraft,
    keepEmptyOnReconnect,
  );
  const {
    selection,
    setSelection,
    drafts,
    select,
    forgetDraft,
    discardOwnDraft,
    prepareReplacement,
  } = selectionState;
  const { restore, mounted } = useConversationRestore(
    session,
    connected,
    restored,
    setRestored,
    select,
    setUsable,
    setError,
    setLoading,
    prepareReplacement,
  );
  const [switching, setSwitching] = useState(false);
  const [historyRequest, setHistoryRequest] = useState<{ sessionId: string; key: number }>();
  const [inlineQuestionsTarget, setInlineQuestionsTarget] = useState<HTMLDivElement | null>(null);
  const sessionInformation = useRef<SessionInformationControl>(null);
  const sessionTrust = useRef<SessionTrustControl>(null);
  const sessionModelScope = useRef<SessionModelScopeControl>(null);
  const sessionExport = useRef<SessionExportControl>(null);
  const sessionImport = useRef<SessionImportControl>(null);
  const sessionBranch = useRef<SessionBranchControl>(null);
  const sessionHandoff = useRef<SessionHandoffControl>(null);
  const switchGeneration = useRef(0);
  const treeControls = useRef<SessionTreeControl>(null);
  const focusAfterSwitch = useRef(false);
  const switchAnnouncement = useRef<string>(undefined);
  const historyRequestId = useRef(0);
  const recent = useSessionVisits(connected && usable, selection?.sessionFile);
  const { unsent, setUnsent, unsentError, retryUnsent } = useUnsentDraft(
    usable,
    selection?.sessionFile,
    session?.sessionId,
  );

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
  }, [selection?.sessionFile, switching]);

  useLayoutEffect(() => {
    if (usable && connected && !switching && session?.status === "ready")
      focusStartupComposer?.(session.inputs.length > 0);
  }, [
    usable,
    connected,
    switching,
    selection?.sessionFile,
    session?.sessionFile,
    session?.status,
    session?.inputs.length,
    focusStartupComposer,
  ]);

  function retry() {
    setLoading(true);
    setError("");
    setUsable(false);
    void restore(session, () => mounted.current);
  }

  async function switchSession(
    target: OpenConversation,
    announce = false,
    openHistory = false,
    ownerReports = false,
    copyDraftFrom?: string,
    openInNewTab = false,
  ) {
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
    newSession.invalidate();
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
      if (
        announce &&
        targetFile &&
        sessionPathKey(targetFile) === sessionPathKey(saved.sessionFile)
      )
        switchAnnouncement.current = openedSessionMessage(discovery, saved.sessionFile);
      const preparedFile = await prepareReplacement(saved, copyDraftFrom, Boolean(copyDraftFrom));
      if (!mounted.current) return false;
      select(saved, preparedFile);
      tabState.switched(saved, target, openInNewTab);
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
      if (attempted) {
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

  const canSwitch = connected && usable && !switching && (Boolean(session) || !selection);

  const tabState = useConversationTabs({
    selection,
    restored,
    connected,
    canSwitch: Boolean(canSwitch),
    mounted,
    closedLastTabRef: closedLastTab,
    select,
    switchSession,
    flushDraft,
    settleDraft,
    isSwitchPaused,
    setSwitchPaused,
    setSwitching,
    onEmptyChange,
  });

  const newSession = useNewSession({
    selection,
    sessionId: session?.sessionId,
    isChat: session?.kind === "chat",
    canSwitch: Boolean(canSwitch),
    switchSession,
  });

  useImperativeHandle(navigationControlRef, () => ({
    newSession() {
      if (!canSwitch) return false;
      newSession.show();
      return true;
    },
    newChat() {
      if (!canSwitch) return false;
      void switchSession({ chat: true });
      return true;
    },
    search() {
      return treeControls.current?.search() ?? false;
    },
  }));

  useSessionShortcuts({
    pins: navigation?.pinnedSessions ?? [],
    visits: recent.visits,
    currentFile: selection?.sessionFile,
    sessionId: session?.sessionId,
    canSwitch: Boolean(canSwitch),
    switchReason: !connected
      ? "Reconnect before switching sessions."
      : switching
        ? "Wait for the session switch to finish."
        : "Session switching is unavailable.",
    open: (target) => void switchSession(target, true),
    create: newSession.show,
    focusTree: () => treeControls.current?.focus() ?? false,
    tabs: tabState.tabs,
    activateTab: (target) => void tabState.activate(target),
  });

  const sessionNavigation = (
    <Fragment key="sessions">
      <SessionTree
        collapsible
        showPaths={showSessionPaths}
        onShowPathsChange={onShowSessionPathsChange}
        controlRef={treeControls}
        discovery={discovery}
        currentFile={selection?.sessionFile}
        background={background}
        canOpen={Boolean(canSwitch)}
        canManage={connected && !switching}
        onOpen={(cwd, sessionFile) => {
          if (
            selection &&
            session?.sessionFile &&
            sessionPathKey(selection.sessionFile) === sessionPathKey(sessionFile) &&
            sessionPathKey(session.sessionFile) === sessionPathKey(sessionFile) &&
            session.status !== "closed"
          )
            announceForeground("This session is already open.");
          else void switchSession({ cwd, sessionFile });
        }}
        onOpenInNewTab={(cwd, sessionFile) =>
          void switchSession({ cwd, sessionFile }, false, false, false, undefined, true)
        }
        onOpenHistory={(cwd, sessionFile) => {
          if (
            session?.sessionFile &&
            session.status !== "closed" &&
            sessionPathKey(session.sessionFile) === sessionPathKey(sessionFile) &&
            selection &&
            sessionPathKey(selection.sessionFile) === sessionPathKey(sessionFile)
          ) {
            setHistoryRequest({ sessionId: session.sessionId, key: ++historyRequestId.current });
          } else {
            void switchSession({ cwd, sessionFile }, false, true);
          }
        }}
        onNewSession={(cwd) => void switchSession({ cwd })}
        onDeleted={(deleted, unsaved) => {
          const key = sessionPathKey(deleted.sessionFile);
          tabState.removeDeleted(deleted.sessionFile);
          if (unsaved) discardOwnDraft(deleted.sessionFile);
          forgetDraft(deleted.sessionFile);
          if (selection && sessionPathKey(selection.sessionFile) === key) {
            closedLastTab.current = true;
            try {
              select(null);
            } catch (failure) {
              setSelection(null);
              const message = failure instanceof Error ? failure.message : String(failure);
              toastForeground(
                `Session deleted, but its local selection could not be cleared: ${message}`,
                "error",
              );
            }
          }
          setUnsent((current) =>
            current && sessionPathKey(current.sessionFile) === key ? null : current,
          );
        }}
        navigation={navigation}
        onNavigation={onNavigation}
        visits={recent.visits}
        toolbarActions={
          <>
            {(selection || (selection === null && !loading && !error)) && (
              <Toolbar.Button
                render={<Button id="new-session" type="button" />}
                disabled={!canSwitch}
                aria-keyshortcuts={canSwitch ? (hasDesktop() ? "Control+N" : "Alt+N") : undefined}
                onClick={newSession.show}
              >
                New workspace session
              </Toolbar.Button>
            )}
            {(selection || (selection === null && !loading && !error)) && (
              <Toolbar.Button
                render={<Button type="button" />}
                disabled={!canSwitch}
                onClick={() => void switchSession({ chat: true })}
              >
                New chat
              </Toolbar.Button>
            )}
          </>
        }
      />
      {recent.error && (
        <div>
          <p>Cannot load recent sessions: {recent.error}</p>
          <Button
            ref={focusConversationWhenRemoved}
            type="button"
            disabled={!connected}
            onClick={recent.retry}
          >
            Retry loading recent sessions
          </Button>
        </div>
      )}
    </Fragment>
  );
  const visibleSession = restored && selection === null ? null : session;
  return [
    sessionNavigation,
    <ConversationTabs
      key="conversation"
      tabs={tabState.tabs}
      selection={selection}
      discovery={discovery}
      canSwitch={Boolean(canSwitch)}
      onActivate={(tab) => void tabState.activate(tab)}
      onClose={(tab) => void tabState.close(tab)}
    >
      <section aria-labelledby="conversation-title" tabIndex={-1}>
        <p id="conversation-title">Conversation</p>
        {loading && (
          <p id={connected ? "session-connection-recovery" : undefined} tabIndex={-1}>
            Loading conversation...
          </p>
        )}
        <ConversationStartupRecovery
          connected={connected}
          loading={loading}
          error={error}
          failed={visibleSession?.status === "failed"}
          working={usable && visibleSession?.status === "ready"}
          canRetry={Boolean(
            canSwitch &&
            selection &&
            session?.sessionFile &&
            sessionPathKey(session.sessionFile) === sessionPathKey(selection.sessionFile),
          )}
          onRestore={retry}
          onStartNew={selectionState.clearUnavailableSelection}
          onRetry={() => {
            if (selection)
              void switchSession({ cwd: selection.cwd, sessionFile: selection.sessionFile });
          }}
          onProviderSetup={onProviderSetup}
        />
        <QuestionRecovery connected={connected} />
        {newSession.dialog}
        <SessionInformation sessionId={visibleSession?.sessionId} controlRef={sessionInformation} />
        <SessionTrustDialog sessionId={visibleSession?.sessionId} controlRef={sessionTrust} />
        <SessionExport sessionId={visibleSession?.sessionId} controlRef={sessionExport} />
        <SessionImport
          sessionId={visibleSession?.sessionId}
          controlRef={sessionImport}
          switchSession={(target) => switchSession(target, false, false, true)}
        />
        <SessionBranch
          sessionId={visibleSession?.sessionId}
          controlRef={sessionBranch}
          generation={switchGeneration}
          isDraftMounted={isDraftMounted}
          switchSession={(target) => switchSession(target, false, false, true)}
        />
        <SessionHandoff
          session={visibleSession}
          controlRef={sessionHandoff}
          generation={switchGeneration}
          isDraftMounted={isDraftMounted}
          switchSession={(target) => switchSession(target, false, false, true)}
        />
        <SessionModelScope
          key={visibleSession?.sessionId ?? "none"}
          sessionId={visibleSession?.sessionId}
          controlRef={sessionModelScope}
        />
        {!connected && (
          <p id="session-connection-recovery" tabIndex={-1}>
            {connecting ? "Connecting." : "Connection lost. Reconnecting."}
          </p>
        )}
        {unsent && (
          <UnsentDraft
            draft={unsent}
            selection={selection}
            disabled={!canSwitch}
            onOpen={() => void switchSession({ cwd: unsent.cwd, sessionFile: unsent.sessionFile })}
            onCopy={() =>
              void switchSession({ cwd: unsent.cwd }, false, false, false, unsent.sessionFile)
            }
          />
        )}
        {unsentError && (
          <UnsentDraftError connected={connected} error={unsentError} onRetry={retryUnsent} />
        )}
        {!drafts.some(
          (draft) =>
            selection &&
            sessionPathKey(draft.sessionFile) === sessionPathKey(selection.sessionFile),
        ) && <StopControl session={visibleSession} connected={connected} />}
        <SessionTranscript
          session={visibleSession}
          messages={visibleSession ? messages : []}
          reading={reading}
          questionPresentation={questionPresentation}
          inlineQuestionsRef={setInlineQuestionsTarget}
        />
        {visibleSession?.queues && <QueuedMessages queues={visibleSession.queues} />}
        {selection && (
          <>
            <p className="break-all text-xs text-muted-foreground">
              Working directory: {selection.cwd}
            </p>
            {!session && !loading && !error && (
              <Button
                ref={focusConversationWhenRemoved}
                type="button"
                disabled={!connected}
                onClick={retry}
              >
                Open conversation
              </Button>
            )}
            {session && session.status !== "ready" && <p>Conversation {session.status}.</p>}
            {session?.status === "closed" && (
              <Button
                type="button"
                disabled={!canSwitch}
                onClick={() =>
                  void switchSession({ cwd: selection.cwd, sessionFile: selection.sessionFile })
                }
              >
                Reopen conversation
              </Button>
            )}
          </>
        )}
        <InputRequests
          session={visibleSession}
          background={background}
          connected={connected}
          feedback={feedback}
          questionPresentation={questionPresentation}
          questionContextExpanded={questionContextExpanded}
          inlineQuestionsTarget={inlineQuestionsTarget}
          onQuestionDialogChange={onQuestionDialogChange}
        />
        {drafts.map((draft) => {
          const active = Boolean(
            selection &&
            sessionPathKey(draft.sessionFile) === sessionPathKey(selection.sessionFile),
          );
          const owner = [session, ...(background ?? [])].find(
            (item) =>
              item?.sessionFile &&
              sessionPathKey(item.sessionFile) === sessionPathKey(draft.sessionFile),
          );
          return (
            <ConversationDraft
              key={sessionPathKey(draft.sessionFile)}
              selection={draft}
              active={active}
              editable={
                active &&
                usable &&
                !!session?.sessionFile &&
                !!selection &&
                sessionPathKey(session.sessionFile) === sessionPathKey(selection.sessionFile)
              }
              session={active ? session : null}
              editorSession={owner ?? undefined}
              connected={connected}
              sendKey={sendKey}
              busySend={busySend}
              editLatestKey={editLatestKey}
              switching={switching}
              registerSwitchDraft={registerSwitchDraft}
              isSwitchPaused={isSwitchPaused}
              historyRequest={historyRequest}
              reading={reading}
              onSessionControl={(id, control, argument, canPresent) => {
                if (control === "hand-off")
                  return sessionHandoff.current?.show(id, argument, canPresent) ?? false;
                if (control === "fork" || control === "clone" || control === "fresh")
                  return sessionBranch.current?.show(id, control, argument, canPresent) ?? false;
                if (control === "export")
                  return sessionExport.current?.show(id, argument, canPresent) ?? false;
                if (control === "import")
                  return sessionImport.current?.show(id, argument, canPresent) ?? false;
                if (control === "session" || control === "changelog")
                  return (
                    sessionInformation.current?.show(id, control, argument, canPresent) ?? false
                  );
                if (control === "trust")
                  return sessionTrust.current?.show(id, argument, canPresent) ?? false;
                if (control === "scoped-models")
                  return sessionModelScope.current?.show(id, argument, canPresent) ?? false;
                if (control === "reload" || control === "copy" || control === "clear")
                  return quickSessionCommand(id, session?.sessionId, control, argument, canPresent);
                if (
                  control !== "new" &&
                  control !== "resume" &&
                  control !== "name" &&
                  control !== "delete"
                )
                  return onSessionControl?.(id, control, argument, canPresent) ?? false;
                return navigationCommand(id, control, argument, canPresent, {
                  session,
                  selection,
                  canSwitch,
                  tree: treeControls.current,
                  newSession: newSession.show,
                  switchSession,
                });
              }}
            />
          );
        })}
      </section>
    </ConversationTabs>,
  ];
}
