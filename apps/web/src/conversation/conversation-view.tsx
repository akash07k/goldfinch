import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import type {
  ComposerSendKey,
  ComposerBusySend,
  ConversationSelection,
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
import { ConversationDraft } from "../composer/conversation-draft";
import { useFrontendDrafts } from "../composer/draft/frontend-drafts";
import {
  ConversationStartupRecovery,
  UnsentDraft,
  UnsentDraftError,
} from "./conversation-startup-recovery";
import { useConversationRestore } from "./conversation-restore";
import { replacedUnsentFile, useConversationSelection } from "./use-conversation-selection";
import { useSwitchDraft } from "./use-switch-draft";
import { isDeletionDraftPaused } from "../sessions/recovery/deletion-draft";
import { useNewSession } from "../sessions/navigation/new-session";
import { renameSession } from "../sessions/navigation/session-discovery";
import { SessionTree } from "../sessions/navigation/tree/session-tree";
import type { SessionControlHandler } from "../platform/desktop-commands";
import { modalOpen, openedSessionMessage, useSessionShortcuts } from "@/sessions/session-shortcuts";
import { sessionPathKey } from "../sessions/session-path";
import { StopControl } from "./stop-control";
import { QueuedMessages } from "./queued-messages";
import { SessionTranscript } from "../transcript/session-transcript";
import { InputRequests } from "../inputs/input-requests";
import { QuestionRecovery } from "../questions/question-recovery";
import { useSessionVisits } from "../sessions/navigation/use-session-visits";
import type { TranscriptMessage } from "../transcript/data/transcript-messages";

type Session = ConversationState["session"];
export function ConversationView({
  session,
  connected,
  messages = [],
  sendKey = "enter",
  busySend = "steer",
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
  onQuestionDialogChange,
}: {
  session: Session;
  connected: boolean;
  messages?: TranscriptMessage[];
  sendKey?: ComposerSendKey;
  busySend?: ComposerBusySend;
  discovery?: SessionDiscovery;
  background?: ConversationState["background"];
  navigation?: NavigationPreferences;
  onNavigation?: (action: NavigationAction) => Promise<NavigationPreferences>;
  focusStartupComposer?: (pendingInput: boolean) => void;
  reading?: ReadingSettings;
  feedback?: FeedbackSettings;
  questionPresentation?: QuestionPresentation;
  onQuestionDialogChange?: (question: { sessionId: string; id: string } | null) => void;
  onSessionControl?: SessionControlHandler;
  onProviderSetup?: () => void;
}) {
  const [usable, setUsable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);
  const { store, error: storageError } = useFrontendDrafts();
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
  );
  const { selection, setSelection, drafts, select, forgetDraft, prepareReplacement } =
    selectionState;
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
  const [unsent, setUnsent] = useState<ConversationSelection | null>(null);
  const [unsentError, setUnsentError] = useState("");
  const [unsentRetry, setUnsentRetry] = useState(0);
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
  const treeControls = useRef<{
    search: () => boolean;
    rename: (cwd: string, sessionFile: string, value?: string) => boolean;
  }>(null);
  const focusAfterSwitch = useRef(false);
  const switchAnnouncement = useRef<string>(undefined);
  const historyRequestId = useRef(0);
  const recent = useSessionVisits(connected && usable, selection?.sessionFile);

  useEffect(() => {
    if (!usable) return;
    try {
      if (!store) throw new Error(storageError ?? "Local draft storage is unavailable.");
      const current = selection?.sessionFile && sessionPathKey(selection.sessionFile);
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
  }, [usable, selection?.sessionFile, session?.sessionId, unsentRetry, store, storageError]);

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
  ) {
    if (target.sessionFile && isDeletionDraftPaused(target.sessionFile)) {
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
      await flushTargetDraft(target.sessionFile);
      flushing = false;
      if (!mounted.current) return false;
      if (target.sessionFile && isDeletionDraftPaused(target.sessionFile))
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
        target.sessionFile &&
        sessionPathKey(target.sessionFile) === sessionPathKey(saved.sessionFile)
      )
        switchAnnouncement.current = openedSessionMessage(discovery, saved.sessionFile);
      const replacedFile =
        copyDraftFrom ?? replacedUnsentFile(target.sessionFile, saved, [unsent, ...drafts]);
      const preparedFile = await prepareReplacement(saved, replacedFile, Boolean(copyDraftFrom));
      if (!mounted.current) return false;
      select(saved, preparedFile);
      setUnsent(null);
      setUsable(true);
      if (openHistory) {
        if (
          !target.sessionFile ||
          sessionPathKey(target.sessionFile) !== sessionPathKey(saved.sessionFile)
        )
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
      if (!ownerReports && !flushing) toastForeground(message, "error");
      return false;
    } finally {
      setSwitchPaused(false);
      if (mounted.current) setSwitching(false);
    }
  }

  const canSwitch = connected && usable && !switching && (Boolean(session) || !selection);

  const newSession = useNewSession({
    selection,
    sessionId: session?.sessionId,
    canSwitch: Boolean(canSwitch),
    switchSession,
  });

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
  });

  return (
    <section aria-labelledby="conversation-title" tabIndex={-1}>
      <p id="conversation-title">Conversation</p>
      <SessionTree
        controlRef={treeControls}
        discovery={discovery}
        currentFile={session?.sessionFile}
        background={background}
        canOpen={Boolean(canSwitch)}
        canManage={connected && !switching}
        onOpen={(cwd, sessionFile) => {
          if (
            session?.sessionFile &&
            sessionPathKey(session.sessionFile) === sessionPathKey(sessionFile) &&
            session.status !== "closed"
          )
            announceForeground("This session is already open.");
          else void switchSession({ cwd, sessionFile });
        }}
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
        onDeleted={(deleted) => {
          const key = sessionPathKey(deleted.sessionFile);
          forgetDraft(deleted.sessionFile);
          if (selection && sessionPathKey(selection.sessionFile) === key) {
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
                focusableWhenDisabled={false}
                aria-keyshortcuts={canSwitch ? "Control+N" : undefined}
                onClick={newSession.show}
              >
                New session
              </Toolbar.Button>
            )}
          </>
        }
      />
      {recent.error && (
        <div>
          <p>Cannot load recent sessions: {recent.error}</p>
          <Button type="button" disabled={!connected} onClick={recent.retry}>
            Retry loading recent sessions
          </Button>
        </div>
      )}
      {loading && (
        <p id={connected ? "session-connection-recovery" : undefined} tabIndex={-1}>
          Loading conversation...
        </p>
      )}
      <ConversationStartupRecovery
        connected={connected}
        loading={loading}
        error={error}
        failed={session?.status === "failed"}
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
      <SessionInformation sessionId={session?.sessionId} controlRef={sessionInformation} />
      <SessionTrustDialog sessionId={session?.sessionId} controlRef={sessionTrust} />
      <SessionExport sessionId={session?.sessionId} controlRef={sessionExport} />
      <SessionImport
        sessionId={session?.sessionId}
        controlRef={sessionImport}
        switchSession={(target) => switchSession(target, false, false, true)}
      />
      <SessionBranch
        sessionId={session?.sessionId}
        controlRef={sessionBranch}
        generation={switchGeneration}
        isDraftMounted={isDraftMounted}
        switchSession={(target) => switchSession(target, false, false, true)}
      />
      <SessionHandoff
        session={session}
        controlRef={sessionHandoff}
        generation={switchGeneration}
        isDraftMounted={isDraftMounted}
        switchSession={(target) => switchSession(target, false, false, true)}
      />
      <SessionModelScope
        key={session?.sessionId ?? "none"}
        sessionId={session?.sessionId}
        controlRef={sessionModelScope}
      />
      {!connected && (
        <p id="session-connection-recovery" tabIndex={-1}>
          Connection lost. Reconnecting.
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
        <UnsentDraftError
          connected={connected}
          error={unsentError}
          onRetry={() => setUnsentRetry((value) => value + 1)}
        />
      )}
      {!drafts.some(
        (draft) =>
          selection && sessionPathKey(draft.sessionFile) === sessionPathKey(selection.sessionFile),
      ) && <StopControl session={session} connected={connected} />}
      <SessionTranscript
        session={session}
        messages={messages}
        reading={reading}
        questionPresentation={questionPresentation}
        inlineQuestionsRef={setInlineQuestionsTarget}
      />
      {session?.queues && <QueuedMessages queues={session.queues} />}
      {selection && (
        <>
          <p className="break-all text-xs text-muted-foreground">
            Working directory: {selection.cwd}
          </p>
          {!session && !loading && !error && (
            <Button type="button" disabled={!connected} onClick={retry}>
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
        session={session}
        background={background}
        connected={connected}
        feedback={feedback}
        questionPresentation={questionPresentation}
        inlineQuestionsTarget={inlineQuestionsTarget}
        onQuestionDialogChange={onQuestionDialogChange}
      />
      {drafts.map((draft) => {
        const active = Boolean(
          selection && sessionPathKey(draft.sessionFile) === sessionPathKey(selection.sessionFile),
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
            switching={switching}
            registerSwitchDraft={registerSwitchDraft}
            isSwitchPaused={isSwitchPaused}
            historyRequest={historyRequest}
            onSessionControl={(id, control, argument, canPresent) => {
              if (control === "hand-off")
                return sessionHandoff.current?.show(id, argument, canPresent) ?? false;
              if (control === "fork" || control === "clone" || control === "clear")
                return sessionBranch.current?.show(id, control, argument, canPresent) ?? false;
              if (control === "export")
                return sessionExport.current?.show(id, argument, canPresent) ?? false;
              if (control === "import")
                return sessionImport.current?.show(id, argument, canPresent) ?? false;
              if (control === "session" || control === "changelog")
                return sessionInformation.current?.show(id, control, argument, canPresent) ?? false;
              if (control === "trust")
                return sessionTrust.current?.show(id, argument, canPresent) ?? false;
              if (control === "scoped-models")
                return sessionModelScope.current?.show(id, argument, canPresent) ?? false;
              if (control === "reload" || control === "copy")
                return quickSessionCommand(id, session?.sessionId, control, argument, canPresent);
              if (control !== "new" && control !== "resume" && control !== "name")
                return onSessionControl?.(id, control, argument, canPresent) ?? false;
              if (argument && control !== "name" && control !== "new")
                return Promise.reject(new Error(`/${control} takes no arguments.`));
              if (id !== session?.sessionId || !canPresent() || !canSwitch || modalOpen())
                return false;
              if (control === "resume") return treeControls.current?.search() ?? false;
              if (!selection) return false;
              if (control === "name") {
                const { cwd, sessionFile } = selection;
                if (!argument) return treeControls.current?.rename(cwd, sessionFile) ?? false;
                return renameSession({ cwd, sessionFile, name: argument }).then(() => {
                  toastForeground("Session renamed.", "success");
                });
              }
              if (argument) {
                void switchSession({ cwd: selection.cwd, name: argument });
                return true;
              }
              newSession.show();
              return true;
            }}
          />
        );
      })}
    </section>
  );
}
